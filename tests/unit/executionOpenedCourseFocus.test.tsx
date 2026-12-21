import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import type { ConversationRecord, WorkspaceRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'
import { HTML_DRAFT_COMMIT_ITEM_ID, emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent } from '../../src/shared/workbench/executionEvents'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

const workspace: WorkspaceRecord = { workspaceId: 'workspace', rootPath: 'C:/workspace', managed: false,
  authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }
const conversation = (conversationId: string, title: string): ConversationRecord => ({
  conversationId, title, workspaceId: workspace.workspaceId, messages: [], attachmentIds: [], inputDraft: '', inputAttachments: [],
  frozenContextRefs: [], runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] }, revision: 1, createdAt: 1, updatedAt: 1,
})
const opened = (name: 'file.write' | 'file.read', documentId = 'new-course', writable = true) => ({ kind: 'read', data: {
  documentId, target: 'host-issued-target', writable,
  kind: 'glx-v2', epoch: 'epoch', revision: 0, project: { pages: [{ id: 'page', title: '第 1 页' }] },
  ...(name === 'file.write' ? { status: 'created', saved: false, dirty: true } : { path: 'lesson.glx' }),
} })
const resultEvent = (sequence: number, toolName: string, result: { kind: string; data?: Record<string, unknown>; code?: string; message?: string } | null,
  changes: Partial<ExecutionEvent> = {}): ExecutionEvent => ({
  eventId: `event-${sequence}`, conversationId: 'a', taskId: 'task', runId: 'run', itemId: `call-${sequence}`,
  time: sequence, sequence, source: 'builtin', type: 'tool', update: 'snapshot',
  data: { status: toolName === 'file.write' ? 'draft-applied' : 'completed', toolName, output: JSON.stringify(result),
    ...(toolName === 'file.read' && result?.data?.path && typeof result.data.documentId === 'string'
      ? { documentId: result.data.documentId } : {}) }, ...changes,
})

function fixture(history: ExecutionEvent[] = []) {
  const conversations = [conversation('a', '当前会话'), conversation('b', '其他会话')]
  const events = [...history], listeners = new Set<(event: ExecutionEvent) => void>()
  const api = {
    workspace: vi.fn(async () => ({ workspace, conversations: structuredClone(conversations) })),
    conversation: vi.fn(async (_workspaceId: string, id: string) => structuredClone(conversations.find(value => value.conversationId === id)!)),
    submissions: vi.fn(async () => []), run: vi.fn(async () => null),
    timeline: vi.fn(async (id: string) => foldExecutionEvents(emptyExecutionProjection(id), events.filter(event => event.conversationId === id))),
    events: vi.fn(async (id: string, after = 0) => ({ events: events.filter(event => event.conversationId === id && event.sequence > after), cursor: after, hasMore: false })),
    blob: vi.fn(async () => ''), edits: vi.fn(async () => []),
    subscribe: vi.fn((listener: (event: ExecutionEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener) }),
  } satisfies Partial<ExecutionDesktopAPI>
  const locate = vi.fn(async (_documentId: string) => {})
  const props = { root: workspace.rootPath, api: api as unknown as ExecutionDesktopAPI,
    captureDocuments: async () => [], prepareSend: async () => true, onLocateDocument: locate }
  return { api, locate, props, emit: (event: ExecutionEvent) => {
    if (!events.some(value => value.eventId === event.eventId)) events.push(event)
    listeners.forEach(listener => listener(event))
  } }
}
async function mount(value: ReturnType<typeof fixture>) {
  const view = render(<ExecutionAssistant {...value.props} />)
  await waitFor(() => expect(value.api.events).toHaveBeenCalledWith('a', expect.any(Number), 5000))
  return view
}
async function switchConversation(title: string) {
  fireEvent.click(screen.getByRole('button', { name: title }))
  await waitFor(() => expect(screen.getByRole('button', { name: title })).toHaveAttribute('aria-current', 'page'))
}

it('opens a live webpage draft once and offers the same document from history without claiming a save', async () => {
  const draft = (sequence: number, id: string) => resultEvent(sequence, '', null, {
    type: 'document.commit', runId: id, itemId: HTML_DRAFT_COMMIT_ITEM_ID,
    data: { applicationStatus: 'applied', status: 'applied', documentId: id, label: '网页草稿已创建', documentName: id + '.html',
      text: id === '展览' ? '网页缺少本地资源：照片.jpg' : '可继续编辑，尚未保存。' },
  })
  const value = fixture([draft(1, '先前')])
  await mount(value)
  await screen.findByRole('button', { name: '打开草稿：先前.html' })
  expect(value.locate).not.toHaveBeenCalled()
  const live = draft(3, '展览')
  act(() => {
    value.emit({ ...draft(2, '外部'), source: 'external-mcp' })
    value.emit(live)
    value.emit(live)
  })
  const open = await screen.findByRole('button', { name: '打开草稿：展览.html' })
  expect(value.locate.mock.calls).toEqual([['展览']])
  expect(screen.getByText('网页缺少本地资源：照片.jpg')).toBeVisible()
  expect(screen.queryByText(/已保存/)).toBeNull()
  fireEvent.click(open)
  expect(value.locate.mock.calls).toEqual([['展览'], ['展览']])
})

it('shows a new GLX draft and a subsequent live open through the existing document locator', async () => {
  const value = fixture()
  await mount(value)
  act(() => value.emit(resultEvent(1, 'file.write', opened('file.write'))))
  await waitFor(() => expect(value.locate).toHaveBeenCalledWith('new-course'))
  act(() => value.emit(resultEvent(2, 'file.read', opened('file.read'))))
  await waitFor(() => expect(value.locate.mock.calls).toEqual([['new-course'], ['new-course']]))
  const created = opened('file.read', 'named-course')
  act(() => value.emit(resultEvent(3, 'file.write', null, { data: { toolName: 'file.write', status: 'written',
    output: JSON.stringify({ ...created, data: { ...created.data, operation: { status: 'success' }, saved: true } }) } })))
  await waitFor(() => expect(value.locate).toHaveBeenLastCalledWith('named-course'))
})

it('keeps readonly, reference, text, failed, external MCP and background results from changing the foreground document', async () => {
  const value = fixture()
  await mount(value)
  const ignored = [
    resultEvent(1, 'file.read', opened('file.read', 'reference-course', false)),
    resultEvent(2, 'file.read', { kind: 'read', data: { text: '参考正文', documentId: 'reference', writable: true } }),
    resultEvent(3, 'file.read', { kind: 'read', data: { kind: 'text', documentId: 'notes', target: 'target', writable: true } }),
    resultEvent(4, 'file.write', { kind: 'read', data: { path: 'saved.glx', openError: '文件已创建，但暂时无法打开' } }),
    resultEvent(5, 'file.read', { kind: 'error', code: 'file-tool-failed', message: '无法打开' }, { data: { toolName: 'file.read', status: 'failed' } }),
    resultEvent(6, 'file.read', opened('file.read'), { source: 'external-mcp' }),
  ]
  act(() => ignored.forEach(value.emit))
  act(() => value.emit(resultEvent(1, 'file.read', opened('file.read', 'background-course'), { eventId: 'background', conversationId: 'b', runId: 'background-run' })))
  await act(async () => {})
  expect(value.locate).not.toHaveBeenCalled()
  act(() => value.emit(resultEvent(7, 'file.write', opened('file.write'))))
  await waitFor(() => expect(value.locate).toHaveBeenCalledOnce())
})

it('does not navigate for loaded history or repeat a consumed result after rerendering or switching conversations', async () => {
  const prior = resultEvent(1, 'file.write', opened('file.write', 'old-course'))
  const value = fixture([prior]), view = await mount(value)
  expect(value.locate).not.toHaveBeenCalled()
  const live = resultEvent(2, 'file.write', opened('file.write'))
  act(() => value.emit(live))
  await waitFor(() => expect(value.locate).toHaveBeenCalledOnce())
  view.rerender(<ExecutionAssistant {...value.props} onLocateDocument={id => value.locate(id)} />)
  act(() => value.emit(live))
  await switchConversation('其他会话')
  await switchConversation('当前会话')
  act(() => value.emit(live))
  await act(async () => {})
  expect(value.locate).toHaveBeenCalledOnce()
})

it('discards a delayed open result after the selected conversation changes', async () => {
  const value = fixture()
  let resolve!: (output: string) => void
  value.api.blob.mockImplementationOnce(() => new Promise<string>(done => { resolve = done }))
  await mount(value)
  const pending = resultEvent(1, 'file.read', null, { data: { toolName: 'file.read', status: 'completed', documentId: 'pending',
    outputRef: { id: 'a'.repeat(64), bytes: 50000, mime: 'text/plain;charset=utf-8' } } })
  act(() => value.emit(pending))
  await waitFor(() => expect(value.api.blob).toHaveBeenCalledOnce())
  await switchConversation('其他会话')
  await act(async () => resolve(JSON.stringify(opened('file.read'))))
  expect(value.locate).not.toHaveBeenCalled()
  await switchConversation('当前会话')
  act(() => value.emit(pending))
  await act(async () => {})
  expect(value.api.blob).toHaveBeenCalledOnce()
  expect(value.locate).not.toHaveBeenCalled()
})

it('does not let an older asynchronous receipt pull focus back from a newer opened course', async () => {
  const value = fixture()
  let resolve!: (output: string) => void
  value.api.blob.mockImplementationOnce(() => new Promise<string>(done => { resolve = done }))
  await mount(value)
  act(() => value.emit(resultEvent(1, 'file.read', null, { data: { toolName: 'file.read', status: 'completed', documentId: 'pending',
    outputRef: { id: 'a'.repeat(64), bytes: 50000, mime: 'text/plain;charset=utf-8' } } })))
  act(() => value.emit(resultEvent(2, 'file.read', opened('file.read', 'latest-course'))))
  await waitFor(() => expect(value.locate.mock.calls).toEqual([['latest-course']]))
  await act(async () => resolve(JSON.stringify(opened('file.read', 'older-course'))))
  expect(value.locate.mock.calls).toEqual([['latest-course']])
})
