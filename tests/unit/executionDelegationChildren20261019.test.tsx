import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'
import type { ExecutionDelegationChildDetail, ExecutionDelegationChildView } from '../../src/shared/workbench/delegation'
import { emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import { useState } from 'react'
import { createExecutionDelegationInteraction } from '../../src/renderer/workbench/ExecutionDelegationChildren'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import { takePendingReveal } from '../../src/renderer/workbench/revealInExplorer'
import type { ConversationRecord, WorkspaceRecord } from '../../src/shared/workbench/conversations'

afterEach(cleanup)

const view = (jobId: string, status = 'running'): ExecutionDelegationChildView => ({ parentRunId: 'parent', jobId,
  childRunId: `run-${jobId}`, goal: `制作${jobId}场景`, status, terminal: status !== 'running', stopped: false,
  target: { project: '演示', path: `pages/${jobId}`, region: { width: 480, height: 280, transform: [1, 0, 0, 1, 40, 60] } },
  artifacts: status === 'ready' ? [{ name: 'scene.html', byteLength: 64 }] : [],
})
const event = (jobId: string, sequence: number, type: ExecutionEvent['type'], data: ExecutionEvent['data']): ExecutionEvent => ({
  eventId: `event-${jobId}-${sequence}`, conversationId: `conversation-${jobId}`, taskId: `task-${jobId}`, runId: `run-${jobId}`,
  itemId: `${type}-${sequence}`, source: 'builtin', sequence, time: sequence, type, update: 'snapshot', data,
})
function detail(child: ExecutionDelegationChildView): ExecutionDelegationChildDetail {
  const projection = foldExecutionEvents(emptyExecutionProjection(`conversation-${child.jobId}`), [
    event(child.jobId, 1, 'text', { text: `子任务${child.jobId}的回复` }),
    event(child.jobId, 2, 'tool', { toolName: 'file.read', label: '读取素材', status: 'returned', output: '素材正文' }),
    event(child.jobId, 3, 'usage', { usage: { inputTokens: 12345, outputTokens: 67890 } }),
  ])
  const run: ExecutionRunRecord = { schemaVersion: 1, runId: child.childRunId!, version: 1, delegatedBy: { runId: child.parentRunId, jobId: child.jobId },
    input: { conversationId: projection.conversationId, taskId: `task-${child.jobId}`, instruction: child.goal, documents: [],
      selection: { model: 'fixture', connection: { id: 'connection', revision: 1, provider: 'fixture', protocol: 'openai-chat',
        baseURL: 'https://fixture.invalid/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'private' },
        billing: { kind: 'token-plan' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } } } },
    status: child.terminal ? 'completed' : 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [],
    steering: [{ submissionId: 'message-1', text: '补充：保持红色按钮', acceptedAt: 2 }],
  }
  return { view: structuredClone(child), run, projection }
}
function fixture(initial: ExecutionDelegationChildView[]) {
  const state = new Map(initial.map(child => [child.jobId, structuredClone(child)]))
  const listeners = new Set<(event: ExecutionEvent) => void>()
  const legacyList = vi.fn(async () => [...state.values()].map(child => structuredClone(child)))
  const api = {
    delegationChild: vi.fn(async ({ jobId }: { jobId: string }) => detail(state.get(jobId)!)),
    delegationStop: vi.fn(async ({ jobId }: { jobId: string }) => {
      const child = { ...state.get(jobId)!, status: 'cancelled', terminal: true, stopped: true }; state.set(jobId, child); return structuredClone(child)
    }),
    delegationMessage: vi.fn(async ({ jobId }: { jobId: string }) => structuredClone(state.get(jobId)!)),
    delegationResume: vi.fn(async () => { const child = view('continued'); state.set(child.jobId, child); return structuredClone(child) }),
    delegationArtifact: vi.fn(async ({ name }: { name: string }) => ({ name, byteLength: 64, text: '<script>window.candidateExecuted = true</script><h1>场景</h1>' })),
    events: vi.fn(async (_conversationId: string, after = 0) => ({ events: [] as ExecutionEvent[], cursor: after, hasMore: false })),
    blob: vi.fn(async () => '完整记录'),
    subscribe: vi.fn((listener: (event: ExecutionEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener) }),
  } satisfies Partial<ExecutionDesktopAPI>
  return { api: { ...api, delegationChildren: legacyList } as unknown as ExecutionDesktopAPI, legacyList, state,
    emit: (entry: ExecutionEvent) => listeners.forEach(listener => listener(entry)) }
}
const parentEntry = (child: ExecutionDelegationChildView, sequence: number, conversationId: string): ExecutionEvent => ({
  ...event(child.jobId, sequence, 'tool', { toolName: 'delegate.agent', delegationChild: child }),
  conversationId, runId: child.parentRunId, itemId: `delegate-${child.jobId}`,
})
function parentProjection(children: readonly ExecutionDelegationChildView[], conversationId = 'parent-conversation') {
  return foldExecutionEvents(emptyExecutionProjection(conversationId), children.map((child, index) => parentEntry(child, index + 1, conversationId)))
}
function ParentTimeline({ api, projection = parentProjection([]) }: { api: ExecutionDesktopAPI; projection?: ReturnType<typeof parentProjection> }) {
  const [interaction, setInteraction] = useState(createExecutionDelegationInteraction)
  return <ExecutionTimeline projection={projection} delegation={{ api, interaction, onInteraction: setInteraction,
    workspaceId: 'workspace', ownerConversationId: projection.conversationId }} />
}
const mount = ({ api, state }: ReturnType<typeof fixture>) => render(<ParentTimeline api={api} projection={parentProjection([...state.values()])} />)
const identity = { workspaceId: 'workspace', conversationId: 'parent-conversation', parentRunId: 'parent', jobId: 'A' }

it('does not turn the destination of an accepted collaboration message into a new task card', () => {
  const child = view('A'), { api } = fixture([child])
  const receipt = { kind: 'read', data: { job: child.jobId, status: 'accepted', submissionId: 'message-one' } }
  const item = { ...parentEntry(child, 1, identity.conversationId), data: { toolName: 'delegate.agent',
    status: 'completed', output: JSON.stringify(receipt) } }
  const projection = foldExecutionEvents(emptyExecutionProjection(identity.conversationId), [item])
  render(<ParentTimeline api={api} projection={projection} />)
  expect(screen.queryByRole('region', { name: '子任务' })).toBeNull()
  expect(api.delegationChild).not.toHaveBeenCalled()
})

it('stops only the selected ACP child from its existing card without native message or resume controls', async () => {
  const child: ExecutionDelegationChildView = { ...view('A'), executionKind: 'acp', childRunId: undefined, target: undefined }
  const { api, state } = fixture([child, view('B')])
  vi.mocked(api.delegationChild!).mockResolvedValue({ view: child, run: null, projection: emptyExecutionProjection('acp') })
  const conversation = identity.conversationId
  const original = { ...parentEntry(child, 1, conversation), data: { toolName: 'delegate.acp', delegationChild: child } }
  const projection = foldExecutionEvents(emptyExecutionProjection(conversation), [original, parentEntry(view('B'), 2, conversation)])
  render(<ParentTimeline api={api} projection={projection} />)
  fireEvent.click(screen.getByRole('button', { name: /制作A场景.*进行中/ }))
  const panel = await screen.findByRole('region', { name: '子任务详情' })
  expect(within(panel).queryByRole('textbox')).toBeNull()
  fireEvent.click(within(panel).getByRole('button', { name: '停止这个子任务' }))
  expect(await within(panel).findByText('已停止')).toBeInTheDocument()
  expect(api.delegationStop).toHaveBeenCalledExactlyOnceWith(identity)
  expect(state.get('B')?.status).toBe('running')
  expect(within(panel).queryByRole('button', { name: '继续这个子任务' })).toBeNull()
  expect(api.delegationMessage).not.toHaveBeenCalled()
  expect(api.delegationResume).not.toHaveBeenCalled()
})

it('opens the original child records, frozen target and candidate source while keeping the parent list compact', async () => {
  const fixtureState = fixture([view('A', 'ready'), view('B')]), { api } = fixtureState
  mount(fixtureState)
  await screen.findByRole('button', { name: /制作A场景.*候选已就绪.*1 份候选/ })
  expect(screen.queryByRole('region', { name: '子任务详情' })).toBeNull()
  expect(api.delegationChild).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /制作A场景.*候选已就绪.*1 份候选/ }))
  const panel = await screen.findByRole('region', { name: '子任务详情' })
  await within(panel).findByText('子任务A的回复')
  expect(panel).toHaveTextContent('演示 / pages/A')
  expect(panel).toHaveTextContent('宽 480 × 高 280 · 位置 40, 60')
  expect(panel).toHaveTextContent('补充：保持红色按钮')
  const group = within(panel).getByRole('article', { name: '工具组' }).querySelector('details')!
  group.open = true; fireEvent(group, new Event('toggle'))
  await within(panel).findByText('读取素材')
  const tool = within(panel).getByRole('article', { name: '工具执行' }).querySelector('details')!
  tool.open = true; fireEvent(tool, new Event('toggle'))
  await within(panel).findByText('素材正文')
  expect(panel).not.toHaveTextContent('12345')
  expect(panel).not.toHaveTextContent('本次用量')
  fireEvent.click(within(panel).getByRole('button', { name: '查看候选：scene.html' }))
  const candidate = await within(panel).findByRole('region', { name: '候选内容' })
  expect(candidate).toHaveTextContent('<script>window.candidateExecuted = true</script>')
  expect(candidate.querySelector('script')).toBeNull()
  expect(api.delegationArtifact).toHaveBeenCalledWith({ ...identity, name: 'scene.html' })
})

it('distinguishes a returned dispatch receipt from the results of two children before and after the parent ends', () => {
  const children = [view('A', 'ready'), view('B', 'failed')]
  const { api } = fixture(children), { conversationId } = identity
  const receipts = children.map((child, i) => ({
    ...parentEntry(child, i + 1, conversationId),
    data: { toolName: 'delegate.agent', label: '执行操作', status: 'pending', output: JSON.stringify({ kind: 'read', data: { job: child.jobId, status: 'running' } }) },
  }))
  const updates = children.map((child, i) => {
    const entry = parentEntry(child, i + 3, conversationId)
    return { ...entry, update: 'append' as const, data: { ...entry.data, jobId: child.jobId } }
  })
  const projection = foldExecutionEvents(emptyExecutionProjection(conversationId), [...receipts, ...updates])
  const { rerender } = render(<ParentTimeline api={api} projection={projection} />)
  expect(screen.getByRole('button', { name: /制作A场景.*候选已就绪/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /制作B场景.*失败/ })).toBeInTheDocument()
  const tools = screen.getAllByRole('article', { name: '工具执行' })
  for (const card of tools) expect(card.querySelector('summary')).toHaveTextContent('已委派')
  const end = { ...event('parent', 5, 'run.end', { status: 'partial' }), conversationId, runId: identity.parentRunId }
  rerender(<ParentTimeline api={api} projection={foldExecutionEvents(projection, [end])} />)
  expect(screen.getByRole('region', { name: '任务过程' })).not.toHaveAttribute('aria-busy', 'true')
  for (const card of tools) {
    const details = card.querySelector('details')!
    details.open = true; fireEvent(details, new Event('toggle'))
    expect(details.querySelector('dd')).toHaveTextContent('已委派')
    expect(details).not.toHaveTextContent('结果未确认')
  }
  expect(api.delegationChild).not.toHaveBeenCalled()
})

it('keeps unknown dispatch results and unmatched pending receipts unconfirmed', () => {
  const child = view('A', 'unknown'), { api } = fixture([child]), { conversationId } = identity
  const first = parentEntry(child, 1, conversationId), second = parentEntry(view('B'), 2, conversationId)
  const pending = parentEntry(view('C'), 3, conversationId)
  const projection = foldExecutionEvents(emptyExecutionProjection(conversationId), [
    { ...first, data: { ...first.data, jobId: child.jobId, status: 'unknown', output: '未知' } },
    { ...second, data: { ...second.data, jobId: 'other', status: 'pending', output: '等待回执' } },
    { ...pending, data: { ...pending.data, jobId: 'C', status: 'pending' } },
  ])
  render(<ParentTimeline api={api} projection={projection} />)
  const tools = screen.getAllByRole('article', { name: '工具执行' })
  expect(tools[0].querySelector('summary')).toHaveTextContent('结果未知')
  expect(screen.getByRole('button', { name: /制作A场景.*结果待确认/ })).toBeInTheDocument()
  expect(tools[1].querySelector('summary')).toHaveTextContent('等待中')
  expect(tools[2].querySelector('summary')).toHaveTextContent('等待中')
})

it('opens a historical readonly analysis report at its original tool slot without native message or resume controls', async () => {
  const analysis: ExecutionDelegationChildView = { ...view('A', 'ready'), goal: '核对叙事结构', executionKind: 'readonly',
    childRunId: undefined, target: undefined, artifacts: [{ name: 'report.md', byteLength: 18 }] }
  const { api } = fixture([analysis])
  vi.mocked(api.delegationChild!).mockResolvedValue({ view: analysis, run: null, projection: emptyExecutionProjection('readonly') })
  const conversationId = 'parent-conversation'
  const original = { ...parentEntry(analysis, 1, conversationId), data: { toolName: 'delegate.readonly', status: 'pending',
    output: JSON.stringify({ kind: 'read', data: { job: analysis.jobId } }) } }
  const later = { ...event('next', 2, 'text', { text: '后来的一轮' }), conversationId }
  const projection = foldExecutionEvents(emptyExecutionProjection(conversationId), [original, later])
  render(<ParentTimeline api={api} projection={projection} />)
  const button = screen.getByRole('button', { name: '查看只读分析' })
  expect(button.closest('[data-execution-item]')).toHaveAttribute('data-execution-item', `${original.runId}:${original.itemId}`)
  expect(api.delegationChild).not.toHaveBeenCalled()
  fireEvent.click(button)
  const panel = await screen.findByRole('region', { name: '子任务详情' })
  expect(await within(panel).findByText('报告已就绪')).toBeInTheDocument()
  expect(within(panel).queryByRole('textbox')).toBeNull()
  expect(within(panel).queryByRole('button', { name: '继续这个子任务' })).toBeNull()
  fireEvent.click(within(panel).getByRole('button', { name: '查看报告：report.md' }))
  expect(await within(panel).findByRole('region', { name: '报告内容' })).toBeInTheDocument()
  expect(api.delegationChild).toHaveBeenCalledExactlyOnceWith(identity)
  expect(api.delegationArtifact).toHaveBeenCalledExactlyOnceWith({ ...identity, name: 'report.md' })
})

it('sends and retries only the selected child, then stops only that child and explicitly continues its history', async () => {
  const fixtureState = fixture([view('A'), view('B')]), { api } = fixtureState
  vi.mocked(api.delegationMessage!).mockRejectedValueOnce(new Error('消息回执未确认'))
  mount(fixtureState)
  fireEvent.click(await screen.findByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  const composer = screen.getByRole('textbox', { name: '给子任务补充消息' })
  fireEvent.change(composer, { target: { value: '先完成关键互动' } })
  fireEvent.click(screen.getByRole('button', { name: '发送给这个子任务' }))
  await screen.findByText('消息回执未确认')
  expect(composer).toHaveValue('先完成关键互动')
  fireEvent.click(screen.getByRole('button', { name: /制作B场景.*进行中/ }))
  await screen.findByText('子任务B的回复')
  fireEvent.click(screen.getByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  fireEvent.click(screen.getByRole('button', { name: '发送给这个子任务' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toHaveValue(''))
  expect(api.delegationMessage).toHaveBeenCalledTimes(2)
  const messages = vi.mocked(api.delegationMessage!).mock.calls.map(([input]) => input)
  expect(messages[0]).toEqual({ ...identity, text: '先完成关键互动', submissionId: expect.any(String) })
  expect(messages[1]).toEqual(messages[0])
  fireEvent.click(screen.getByRole('button', { name: '停止这个子任务' }))
  await screen.findByRole('textbox', { name: '子任务续接要求' })
  expect(api.delegationStop).toHaveBeenCalledWith(identity)
  fireEvent.change(screen.getByRole('textbox', { name: '子任务续接要求' }), { target: { value: '沿当前成果修正按钮' } })
  fireEvent.click(screen.getByRole('button', { name: '继续这个子任务' }))
  await screen.findByText('子任务continued的回复')
  expect(api.delegationResume).toHaveBeenCalledWith({ ...identity, text: '沿当前成果修正按钮', submissionId: expect.any(String) })
  expect(screen.getByRole('button', { name: /制作B场景.*进行中/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /制作continued场景/ }).closest('[data-execution-item]')).toHaveAttribute('data-execution-item', 'parent:delegate-A')
})

it('keeps child drafts and ignores a late detail read after a different child is selected', async () => {
  const fixtureState = fixture([view('A'), view('B')]), { api } = fixtureState
  mount(fixtureState)
  fireEvent.click(await screen.findByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  fireEvent.change(screen.getByRole('textbox', { name: '给子任务补充消息' }), { target: { value: 'A的未发消息' } })
  let resolve!: (value: ExecutionDelegationChildDetail) => void
  vi.mocked(api.delegationChild!).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  fireEvent.click(screen.getByRole('button', { name: /制作B场景.*进行中/ }))
  await waitFor(() => expect(api.delegationChild).toHaveBeenCalledWith({ ...identity, jobId: 'B' }))
  fireEvent.click(screen.getByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  await act(async () => resolve(detail(view('B'))))
  expect(screen.queryByText('子任务B的回复')).toBeNull()
  expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toHaveValue('A的未发消息')
})

it('folds live child replies and tool events, using the cursor only for a missing event', async () => {
  const fixtureState = fixture([view('A')]), { api, emit } = fixtureState
  mount(fixtureState)
  fireEvent.click(await screen.findByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  const reads = vi.mocked(api.delegationChild!).mock.calls.length
  await act(async () => emit(event('A', 4, 'text', { text: '实时新增回复' })))
  expect(screen.getByText('实时新增回复')).toBeInTheDocument()
  const tool = event('A', 5, 'tool', { label: '处理素材', toolName: 'file.read', status: 'returned' })
  await act(async () => emit(tool))
  const state = event('A', 6, 'run.state', { status: 'running' }), last = event('A', 7, 'text', { text: '补拉后的回复' })
  vi.mocked(api.events).mockResolvedValueOnce({ events: [state, last], cursor: 7, hasMore: false })
  await act(async () => emit(last))
  expect(api.events).toHaveBeenCalledExactlyOnceWith('conversation-A', 5, 100)
  expect(await screen.findByText('补拉后的回复')).toBeInTheDocument()
  expect(api.delegationChild).toHaveBeenCalledTimes(reads)
  expect(fixtureState.legacyList).not.toHaveBeenCalled()

  const latest = detail(view('A'))
  latest.run!.steering!.push({ submissionId: 'message-2', text: '另一子任务确认素材已齐', senderRunId: 'sibling', acceptedAt: 8 })
  vi.mocked(api.delegationChild!).mockResolvedValueOnce(latest)
  await act(async () => emit({ ...event('A', 8, 'text', { status: 'accepted', text: '已收到协作消息' }), itemId: 'steering:message-2' }))
  expect(await screen.findByText('另一子任务确认素材已齐')).toBeInTheDocument()
  expect(screen.getByText('补拉后的回复')).toBeInTheDocument()
  expect(api.delegationChild).toHaveBeenCalledTimes(reads + 1)
})

it('loads a newly attached child run once when its card was opened before launch', async () => {
  const running = view('A')
  const preparing = { ...running, childRunId: undefined, status: 'pending' }
  const { api } = fixture([running])
  vi.mocked(api.delegationChild!).mockResolvedValueOnce({ view: preparing, run: null, projection: emptyExecutionProjection('unstarted-child') })
  let projection = parentProjection([preparing])
  const { rerender } = render(<ParentTimeline api={api} projection={projection} />)
  fireEvent.click(screen.getByRole('button', { name: /制作A场景.*准备中/ }))
  await waitFor(() => expect(screen.getByRole('region', { name: '子任务详情' })).toHaveAttribute('aria-busy', 'false'))
  expect(api.delegationChild).toHaveBeenCalledTimes(1)
  projection = foldExecutionEvents(projection, [parentEntry(running, 2, projection.conversationId)])
  rerender(<ParentTimeline api={api} projection={projection} />)
  await screen.findByText('子任务A的回复')
  expect(api.delegationChild).toHaveBeenCalledTimes(2)
})

it('keeps the original child card between two parent turns while its status changes and history pages', async () => {
  const child = view('A'), fixtureState = fixture([child]), { api } = fixtureState
  const conversationId = 'parent-conversation'
  const parentReply = { ...event('parent', 2, 'text', { text: '第二轮的回复' }), conversationId, time: 30 }
  let projection = foldExecutionEvents(parentProjection([child]), [parentReply])
  const { rerender } = render(<ParentTimeline api={api} projection={projection} />)
  const original = screen.getByRole('region', { name: '子任务' }).closest('[data-execution-item]')!
  const reply = screen.getByText('第二轮的回复')
  expect(original.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const published = { ...child, status: 'ready', terminal: true,
    published: [{ name: '计划.md', path: 'C:/fixture/计划.md', operationId: 'save-plan' }] }
  projection = foldExecutionEvents(projection, [{ ...parentEntry(published, 3, conversationId), time: 40 }])
  rerender(<ParentTimeline api={api} projection={projection} />)
  expect(screen.getByRole('button', { name: /制作A场景.*已保存/ }).closest('[data-execution-item]')).toBe(original)
  fireEvent.click(within(original as HTMLElement).getByRole('button', { name: '打开已保存文件：计划.md' }))
  expect(takePendingReveal()).toEqual({ path: 'C:/fixture/计划.md', kind: 'file', open: true })
  expect(original.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  projection = foldExecutionEvents(projection, Array.from({ length: 105 }, (_, index) => ({
    ...event('later-parent', index + 4, 'text', { text: `后续回复 ${index}` }), conversationId, time: 41 + index,
  })))
  rerender(<ParentTimeline api={api} projection={projection} />)
  expect(screen.queryByRole('region', { name: '子任务' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /读取更早记录/ }))
  expect(await screen.findByRole('button', { name: /制作A场景.*已保存/ })).toBeInTheDocument()
  expect(api.delegationChild).not.toHaveBeenCalled()
  expect(fixtureState.legacyList).not.toHaveBeenCalled()
})

it('shows the host frozen current-object frame when no placement region was requested', async () => {
  const child = view('A')
  child.target = { project: '现稿', path: 'surface:main/object:focus' }
  child.frame = { width: 320, height: 180, transform: [1, 0, 0, 1, 24, 36] }
  const fixtureState = fixture([child]), { api } = fixtureState
  mount(fixtureState)
  fireEvent.click(await screen.findByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  expect(screen.getByRole('region', { name: '子任务详情' })).toHaveTextContent('宽 320 × 高 180 · 位置 24, 36')
  expect(api.delegationMessage).not.toHaveBeenCalled()
  expect(api.delegationResume).not.toHaveBeenCalled()
})

it('keeps an in-flight child operation busy across panel switches and releases only its own draft', async () => {
  const fixtureState = fixture([view('A'), view('B')]), { api } = fixtureState
  let resolve!: (value: ExecutionDelegationChildView) => void
  vi.mocked(api.delegationMessage!).mockImplementationOnce(() => new Promise(done => { resolve = done }))
  mount(fixtureState)
  fireEvent.click(await screen.findByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  fireEvent.change(screen.getByRole('textbox', { name: '给子任务补充消息' }), { target: { value: 'A的发送内容' } })
  fireEvent.click(screen.getByRole('button', { name: '发送给这个子任务' }))
  fireEvent.click(screen.getByRole('button', { name: /制作B场景.*进行中/ }))
  await screen.findByText('子任务B的回复')
  fireEvent.change(screen.getByRole('textbox', { name: '给子任务补充消息' }), { target: { value: 'B的未发草稿' } })
  fireEvent.click(screen.getByRole('button', { name: /制作A场景.*进行中/ }))
  await screen.findByText('子任务A的回复')
  expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '发送给这个子任务' })).toBeDisabled()
  await act(async () => resolve(view('A')))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toBeEnabled())
  expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: /制作B场景.*进行中/ }))
  await screen.findByText('子任务B的回复')
  expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toHaveValue('B的未发草稿')
})

it('hides usage from ordinary chat and its history search while retaining the provider records', async () => {
  const source = detail(view('A')).projection
  const usageEvent = event('A', 3, 'usage', { text: '合计 80235', usage: { totalTokens: 80235 } })
  const searchEvents = vi.fn(async () => ({ hits: [{ event: usageEvent, excerpt: '合计 80235' }], cursor: 3, hasMore: false }))
  render(<ExecutionTimeline projection={source} searchEvents={searchEvents} />)
  expect(screen.queryByText('本次用量')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '搜索历史' }))
  fireEvent.change(screen.getByRole('textbox', { name: '历史关键词' }), { target: { value: '合计' } })
  fireEvent.click(screen.getByRole('button', { name: '搜索全部历史' }))
  await screen.findByText('本页找到 0 条历史事件，已搜索到末尾。历史快照可能已被后续更新替换。')
  expect(screen.queryByText('合计 80235')).toBeNull()
  expect(source.items.some(item => item.type === 'usage')).toBe(true)
})

it('retains a child draft and unconfirmed submission identity after switching parent conversations', async () => {
  const { api } = fixture([view('A'), view('B')])
  const workspace: WorkspaceRecord = { workspaceId: 'workspace', rootPath: 'C:/fixture', managed: false, authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }
  const conversations: ConversationRecord[] = ['A', 'B'].map(id => ({ conversationId: `parent-${id}`, workspaceId: 'workspace', title: `父会话 ${id}`,
    messages: [{ messageId: `user-${id}`, role: 'user', text: `父任务${id}`, createdAt: 1, attachmentIds: [] }], attachmentIds: [],
    runIndex: { builtinRunIds: ['parent'], externalRunIds: [], externalPortIds: [] }, inputDraft: '', inputAttachments: [], frozenContextRefs: [], revision: 1, createdAt: 1, updatedAt: 1 }))
  Object.assign(api, {
    workspace: vi.fn(async () => ({ workspace, conversations })), conversations: vi.fn(async () => conversations),
    conversation: vi.fn(async (_workspaceId: string, conversationId: string) => conversations.find(value => value.conversationId === conversationId) ?? null),
    submissions: vi.fn(async () => []), run: vi.fn(async () => null),
    timeline: vi.fn(async (conversationId: string) => parentProjection([view(conversationId === 'parent-A' ? 'A' : 'B')], conversationId)),
    events: vi.fn(async (_conversationId: string, after = 0) => ({ events: [], cursor: after, hasMore: false })),
  })
  vi.mocked(api.delegationMessage!).mockRejectedValueOnce(new Error('消息回执未确认'))
  render(<ExecutionAssistant root="C:/fixture" api={api} captureDocuments={async () => []} prepareSend={async () => true} />)
  const show = async (id: 'A' | 'B') => {
    const button = await screen.findByRole('button', { name: new RegExp(`制作${id}场景.*进行中`) })
    if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button)
  }
  await show('A')
  await screen.findByText('子任务A的回复')
  fireEvent.change(screen.getByRole('textbox', { name: '给子任务补充消息' }), { target: { value: '父A子任务的未确认消息' } })
  fireEvent.click(screen.getByRole('button', { name: '发送给这个子任务' }))
  await screen.findByText('消息回执未确认')
  fireEvent.click(screen.getByRole('button', { name: '父会话 B' }))
  await show('B')
  await screen.findByText('子任务B的回复')
  fireEvent.change(screen.getByRole('textbox', { name: '给子任务补充消息' }), { target: { value: '父B子任务的新草稿' } })
  fireEvent.click(screen.getByRole('button', { name: '父会话 A' }))
  await show('A')
  await screen.findByText('子任务A的回复')
  expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toHaveValue('父A子任务的未确认消息')
  fireEvent.click(screen.getByRole('button', { name: '发送给这个子任务' }))
  await waitFor(() => expect(api.delegationMessage).toHaveBeenCalledTimes(2))
  const [first, second] = vi.mocked(api.delegationMessage!).mock.calls.map(([input]) => input)
  expect(second).toEqual(first)
  fireEvent.click(screen.getByRole('button', { name: '父会话 B' }))
  await show('B')
  await screen.findByText('子任务B的回复')
  expect(screen.getByRole('textbox', { name: '给子任务补充消息' })).toHaveValue('父B子任务的新草稿')
})

it('explains how to retry a preparation failure without offering a nonexistent child session', async () => {
  const child = view('A', 'failed'); delete child.childRunId
  const fixtureState = fixture([child]), { api } = fixtureState
  vi.mocked(api.delegationChild!).mockResolvedValue({ view: child, run: null, projection: emptyExecutionProjection('unstarted-child') })
  mount(fixtureState)
  fireEvent.click(await screen.findByRole('button', { name: /制作A场景.*失败/ }))
  const composer = await screen.findByRole('textbox', { name: '子任务续接要求' })
  fireEvent.change(composer, { target: { value: '重新准备来源后继续' } })
  expect(screen.getByRole('button', { name: '继续这个子任务' })).toBeDisabled()
  expect(screen.getByText(/请回到主对话，让果铃AI重新准备材料后重试/)).toBeVisible()
  expect(api.delegationResume).not.toHaveBeenCalled()
})

it('retries a failed continuation from the original child and keeps the failed draft available', async () => {
  const original = view('A', 'ready')
  const failed = { ...view('failed', 'failed'), childRunId: undefined, reason: '准备原始材料失败',
    resumedFrom: { runId: original.parentRunId, jobId: original.jobId, childRunId: original.childRunId! } }
  const { api, state } = fixture([failed])
  vi.mocked(api.delegationChild!).mockImplementation(async ({ jobId }) => jobId === failed.jobId
    ? { view: failed, run: null, projection: emptyExecutionProjection('unstarted-child') } : detail(state.get(jobId)!))
  vi.mocked(api.delegationResume!).mockResolvedValueOnce(failed)
  render(<ParentTimeline api={api} projection={parentProjection([failed])} />)
  const originalCard = screen.getByRole('button', { name: /制作failed场景.*失败/ }).closest('[data-execution-item]')
  fireEvent.click(screen.getByRole('button', { name: /制作failed场景.*失败/ }))
  const composer = screen.getByRole('textbox', { name: '子任务续接要求' })
  fireEvent.change(composer, { target: { value: '用原子任务重试' } })
  fireEvent.click(screen.getByRole('button', { name: '继续这个子任务' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '继续这个子任务' })).toBeEnabled())
  expect(composer).toHaveValue('用原子任务重试')
  expect(screen.getByText('准备原始材料失败')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '继续这个子任务' }))
  await screen.findByText('子任务continued的回复')
  const [first, second] = vi.mocked(api.delegationResume!).mock.calls.map(([input]) => input)
  expect(first).toEqual({ ...identity, text: '用原子任务重试', submissionId: expect.any(String) })
  expect(second).toEqual({ ...first, submissionId: expect.any(String) })
  expect(second.submissionId).not.toBe(first.submissionId)
  expect(screen.getByRole('button', { name: /制作continued场景/ }).closest('[data-execution-item]')).toBe(originalCard)
})
