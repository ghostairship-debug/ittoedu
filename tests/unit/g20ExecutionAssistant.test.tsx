import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionAssistant, type ExecutionAssistantHandle } from '../../src/renderer/workbench/ExecutionAssistant'
import { executionDisplay } from '../../src/core/tools/executionDisplay'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { RegionDraftModel } from '../../src/renderer/workbench/attachments/regionDraftModel'
import type { VisualRegion } from '../../src/shared/workbench/visualRegion'
import { createRef } from 'react'
import { WorkspaceResources } from '../../src/renderer/lessonWorkspace/view/WorkspaceResources'
import { useWorkbenchLayoutPrefs } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import type { LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/lessonWorkspaceViewTypes'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { WorkbenchSessionPortalProvider } from '../../src/renderer/workbench/WorkbenchSessionPortal'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import type { ConversationRecord, WorkspaceRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ExecutionDesktopAPI, ExecutionSendResult, ExecutionSubmissionRecord } from '../../src/shared/workbench/executionDesktop'
import { emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import { ExecutionTimelineReadModel } from '../../src/shared/workbench/executionTimelineReadModel'
import type { ExecutionTimelineEntryPage } from '../../src/shared/workbench/executionTimelineWindow'
import type { ExecutionSettingsView } from '../../src/shared/workbench/executionSettings'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import { GlxAiDocument, useGlxAiFocus, useGlxPassageReference } from '../../src/renderer/glx/useGlxAiFocus'
import { useGlxFlowFocus } from '../../src/renderer/glx/useGlxFlowFocus'
import { glxFocusReferences } from '../../src/renderer/glx/glxAiFocus'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { createNamedSelectionFixture } from '../helpers/g20NamedSelectionFixture'
import { restoreLegacyBoard } from '../fixtures/legacyStudioBoards'
import { captureDocumentReference, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { XlsxChartSourceTabs } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { executionInputMessages } from '../../src/shared/workbench/executionInputMessages'

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals() })

it('windowed Assistant uses bounded page/body IPC and global pending facts without downloading raw history', async () => {
  const original = conversation('a', '窗口会话')
  original.messages.push({ messageId: 'user', role: 'user', text: '当前目标', createdAt: 1, attachmentIds: [] })
  const { api, emit } = executionFixture([original])
  let projection = foldExecutionEvents(emptyExecutionProjection('a'), Array.from({ length: 220 }, (_, index): ExecutionEvent => ({
    conversationId: 'a', taskId: 'task', runId: 'run', eventId: `window-${index}`, itemId: `row-${index}`, time: index + 100,
    sequence: index + 1, source: 'builtin', type: 'reasoning', update: 'snapshot', data: { text: `历史行 ${index}` },
  })))
  const long = '完整答复正文'.repeat(5000)
  projection = foldExecutionEvents(projection, [
    { ...streamEvent(221, long), time: 1000 },
    { ...streamEvent(222, ''), time: 0, runId: 'waiting', itemId: 'question', type: 'tool', data: { toolName: 'ask_user', status: 'waiting', question: { text: '全局选择仍可用？', multiple: false, options: [{ label: '继续当前稿' }] } } },
    { ...streamEvent(223, '', 'ended'), time: 0 },
  ])
  const reader = new ExecutionTimelineReadModel(projection, original.messages)
  api.timelineWindow = vi.fn(async input => structuredClone(reader.entryPage(input)))
  api.timelineGroup = vi.fn(async input => structuredClone(reader.groupPage(input)))
  api.timelineBody = vi.fn(async input => structuredClone(reader.readBody(input)))
  api.releaseTimeline = vi.fn(async () => {})
  vi.mocked(api.conversation).mockResolvedValue({ ...original, revision: 2, messages: [...original.messages,
    { messageId: 'ended-reply', role: 'assistant', text: '任务收尾', createdAt: 2, attachmentIds: [], runId: 'ended' }] })
  const view = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await screen.findByText('全局选择仍可用？')
  await waitFor(() => expect(api.conversation).toHaveBeenCalledTimes(1))
  expect(api.timeline).not.toHaveBeenCalled(); expect(api.events).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /继续读取内容/ }))
  await waitFor(() => expect(api.timelineBody).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run', itemId: 'answer', part: 0, maxChars: 24000 })))
  const next = { ...streamEvent(224, '新后缀'), time: 1001 }
  projection = foldExecutionEvents(projection, [next]); reader.update(projection)
  act(() => emit(next))
  await waitFor(() => expect(vi.mocked(api.timelineWindow!).mock.calls.length).toBeGreaterThan(1))
  expect(api.timeline).not.toHaveBeenCalled(); expect(api.events).not.toHaveBeenCalled(); expect(api.conversation).toHaveBeenCalledTimes(1)
  const consumer = vi.mocked(api.timelineWindow!).mock.calls[0]![0].consumerId
  view.unmount(); expect(api.releaseTimeline).toHaveBeenCalledWith('a', consumer)
})

it('windowed Assistant preserves a requested older range through streaming and rejects its stale response facts', async () => {
  const original = conversation('a', '窗口顺序')
  original.messages.push({ messageId: 'user', role: 'user', text: '目标', createdAt: 0, attachmentIds: [] })
  const { api, emit } = executionFixture([original])
  let projection = foldExecutionEvents(emptyExecutionProjection('a'), Array.from({ length: 250 }, (_, index): ExecutionEvent => ({
    ...streamEvent(index + 1, `窗口行 ${index}`), itemId: `row-${index}`,
  })))
  const reader = new ExecutionTimelineReadModel(projection, original.messages), old = deferred<ExecutionTimelineEntryPage>()
  let pendingPage: ExecutionTimelineEntryPage | undefined
  api.timelineWindow = vi.fn(async input => {
    if (input.start !== undefined && !pendingPage) { pendingPage = structuredClone(reader.entryPage(input)); return old.promise }
    return structuredClone(reader.entryPage(input))
  })
  api.timelineGroup = vi.fn(async input => structuredClone(reader.groupPage(input)))
  api.timelineBody = vi.fn(async input => structuredClone(reader.readBody(input)))
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await screen.findByText('窗口行 249')
  fireEvent.click(screen.getByRole('button', { name: /读取更早记录/ }))
  await waitFor(() => expect(pendingPage).toBeDefined())
  const next = { ...streamEvent(251, '最新可见行'), itemId: 'row-250' }
  projection = foldExecutionEvents(projection, [next]); reader.update(projection)
  act(() => emit(next)); await screen.findByText('窗口行 50')
  expect(screen.queryByText('最新可见行')).toBeNull()
  await act(async () => { old.resolve(pendingPage!); await old.promise })
  expect(screen.getByText('窗口行 50')).toBeInTheDocument()
  expect(screen.queryByText('最新可见行')).toBeNull()
  const latestRead = vi.mocked(api.timelineWindow!).mock.calls.at(-1)![0]
  expect(latestRead.start).toBe(pendingPage!.start)
  fireEvent.click(screen.getByRole('button', { name: /回到最新/ }))
  await screen.findByText('最新可见行')
  expect(api.timeline).not.toHaveBeenCalled(); expect(api.events).not.toHaveBeenCalled()
})

it('windowed Assistant restores the existing reading range before its first read after switching conversations', async () => {
  const first = conversation('a', '甲会话'), second = conversation('b', '乙会话')
  for (const record of [first, second]) record.messages.push({ messageId: `user-${record.conversationId}`, role: 'user', text: '目标', createdAt: 0, attachmentIds: [] })
  const { api, emit } = executionFixture([first, second])
  let a = foldExecutionEvents(emptyExecutionProjection('a'), Array.from({ length: 250 }, (_, index): ExecutionEvent => ({ ...streamEvent(index + 1, `甲历史 ${index}`), itemId: `row-${index}` })))
  const b = foldExecutionEvents(emptyExecutionProjection('b'), [{ ...streamEvent(1, '乙当前内容'), conversationId: 'b' }])
  const readers = new Map([['a', new ExecutionTimelineReadModel(a, first.messages)], ['b', new ExecutionTimelineReadModel(b, second.messages)]])
  api.timelineWindow = vi.fn(async input => structuredClone(readers.get(input.conversationId)!.entryPage(input)))
  api.timelineGroup = vi.fn(async input => structuredClone(readers.get(input.conversationId)!.groupPage(input)))
  api.timelineBody = vi.fn(async input => structuredClone(readers.get(input.conversationId)!.readBody(input)))
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await screen.findByText('甲历史 249')
  fireEvent.click(screen.getByRole('button', { name: /读取更早记录/ })); await screen.findByText('甲历史 50')
  const previous = vi.mocked(api.timelineWindow!).mock.calls.at(-1)![0]
  fireEvent.click(screen.getByRole('button', { name: '乙会话' })); await screen.findByText('乙当前内容')
  const calls = vi.mocked(api.timelineWindow!).mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: '甲会话' })); await screen.findByText('甲历史 50')
  const resumed = vi.mocked(api.timelineWindow!).mock.calls.slice(calls).find(([input]) => input.conversationId === 'a')![0]
  expect(resumed.start).toBe(previous.start)
  expect(resumed.anchorKey).toBeDefined()
  expect(screen.queryByText('甲历史 249')).toBeNull()
  const next = { ...streamEvent(251, '甲新的尾部'), itemId: 'row-250' }
  a = foldExecutionEvents(a, [next]); readers.get('a')!.update(a); act(() => emit(next))
  await waitFor(async () => {
    const last = vi.mocked(api.timelineWindow!).mock.results.at(-1)!
    expect((await last.value).cursor).toBe(251)
  })
  expect(screen.getByText('甲历史 50')).toBeInTheDocument(); expect(screen.queryByText('甲新的尾部')).toBeNull()
})

const workspace: WorkspaceRecord = { workspaceId: 'workspace', rootPath: 'C:/workspace', managed: false, authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }
const conversation = (id: string, title: string, inputDraft = ''): ConversationRecord => ({
  conversationId: id, workspaceId: workspace.workspaceId, title, messages: [], attachmentIds: [],
  runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] }, inputDraft, inputAttachments: [], frozenContextRefs: [], revision: 1, createdAt: 1, updatedAt: 1,
})
const run = (conversationId: string): ExecutionRunRecord => ({
  schemaVersion: 1, runId: 'run', version: 1, input: { conversationId, taskId: 'task', instruction: 'instruction',
    selection: { connection: { id: 'connection', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'account',
      auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'token-plan' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }, model: 'model' }, documents: [] }, status: 'running', createdAt: 1, updatedAt: 1,
  messages: [], initialMessageCount: 0, requests: [], tools: [],
})

function executionFixture(initial: ConversationRecord[]) {
  const state = new Map(initial.map(value => [value.conversationId, structuredClone(value)]))
  let next = initial.length
  const listeners = new Set<(event: ExecutionEvent) => void>()
  const api: ExecutionDesktopAPI = {
    workspace: vi.fn(async () => ({ workspace, conversations: [...state.values()].map(value => structuredClone(value)) })),
    conversations: vi.fn(async () => [...state.values()].map(value => structuredClone(value))),
    createConversation: vi.fn(async (_workspaceId, title = '新会话', home) => {
      const created = { ...conversation(`c${++next}`, title), home: home ? { ...home, workspaceId: _workspaceId } : undefined }; state.set(created.conversationId, created); return structuredClone(created)
    }),
    setConversationHome: vi.fn(async input => {
      const saved = { ...state.get(input.conversationId)!, home: input.home ? { ...input.home, workspaceId: input.workspaceId } : undefined }
      state.set(saved.conversationId, saved); return structuredClone(saved)
    }),
    conversation: vi.fn(async (_workspaceId, id) => structuredClone(state.get(id) ?? null)),
    draft: vi.fn(async (input: Parameters<ExecutionDesktopAPI['draft']>[0]) => {
      const current = state.get(input.conversationId)!
      if (current.revision !== input.expectedRevision) throw new Error('stale')
      const saved: ConversationRecord = { ...current, inputDraft: input.text, draftTarget: input.draftTarget, inputAttachments: input.attachments ?? [], revision: current.revision + 1,
        frozenContextRefs: input.documents.map((value, index) => ({ contextRefId: `ref-${index}`, documentId: value.documentId,
          epoch: value.epoch, revision: value.revision, writeScope: value.writable })) }
      state.set(saved.conversationId, saved); return structuredClone(saved)
    }),
    renameConversation: vi.fn(async input => {
      const saved = { ...state.get(input.conversationId)!, title: input.title, revision: input.expectedRevision + 1 }
      state.set(saved.conversationId, saved); return structuredClone(saved)
    }),
    deleteConversation: vi.fn(async input => { state.delete(input.conversationId) }),
    send: vi.fn(async input => {
      const current = state.get(input.conversationId)!
      if (current.revision !== input.expectedRevision) throw new Error('stale')
      const saved = { ...current, inputDraft: '', inputAttachments: [], revision: current.revision + 1, messages: [...current.messages,
        { messageId: input.submissionId, role: 'user' as const, text: input.text, createdAt: 2, attachmentIds: [], runId: 'run' }],
        runIndex: { ...current.runIndex, builtinRunIds: [...current.runIndex.builtinRunIds, 'run'] } }
      state.set(saved.conversationId, saved); return { run: run(input.conversationId), conversation: structuredClone(saved), submission: {
        submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId, state: 'accepted' as const,
        mode: input.mode ?? 'queue' as const, studioPlan: input.studioPlan, text: input.text, documents: input.documents, attachments: input.attachments ?? [],
        model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'teacher-account', billing: 'token-plan' }, createdAt: 2, updatedAt: 2, runId: 'run',
      } }
    }),
    submission: vi.fn(async () => null), submissions: vi.fn(async () => []),
    deleteSubmission: vi.fn(async () => { throw new Error('unused') }), pauseQueue: vi.fn(async () => {}), resumeQueue: vi.fn(async () => {}),
    run: vi.fn(async () => null), stop: vi.fn(async () => null),
    events: vi.fn(async (_conversationId, after = 0) => ({ events: [], cursor: after, hasMore: false })),
    searchEvents: vi.fn(async () => ({ hits: [], cursor: 0, hasMore: false })),
    timeline: vi.fn(async id => emptyExecutionProjection(id)), blob: vi.fn(async () => 'blob'), edits: vi.fn(async () => []),
    subscribe: vi.fn(listener => { listeners.add(listener); return () => listeners.delete(listener) }), subscribeEdits: vi.fn(() => () => {}),
  }
  return { api, state, emit: (event: ExecutionEvent) => listeners.forEach(listener => listener(event)) }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
it('keeps the home draft and its materials menu available without exposing workflow or document capture in chat', async () => {
  const { api } = executionFixture([conversation('a', '首页', '保留这份草稿')])
  const capture = vi.fn(), select = vi.fn(async () => [])
  vi.stubGlobal('desktopAPI', { captureAuthoringObservation: capture, attachments: { select } })
  const surface = { mode: 'home', hasDocument: false, section: null, composerRef: createRef<HTMLTextAreaElement>() } as WorkbenchSurface
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
      captureDocuments={async () => []} prepareSend={async () => true} />
  </WorkbenchSurfaceContext.Provider>)
  const draft = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(draft).toHaveValue('保留这份草稿'))
  expect(screen.queryByLabelText('打开工作流画布')).toBeNull()
  expect(screen.queryByRole('button', { name: '选区' })).toBeNull()
  draft.focus()
  fireEvent.keyDown(draft, { key: 'x', ctrlKey: true, shiftKey: true })
  fireEvent.click(screen.getByRole('button', { name: '添加参考资料' }))
  const menu = within(await screen.findByRole('menu', { name: '添加内容' }))
  expect(menu.queryByRole('menuitem', { name: /框选|选区/ })).toBeNull()
  fireEvent.click(menu.getByRole('menuitem', { name: '添加附件（图片或文档）' }))
  await waitFor(() => expect(select).toHaveBeenCalledOnce())
  expect(capture).not.toHaveBeenCalled()
  expect(draft).toHaveValue('保留这份草稿')
  expect(api.send).not.toHaveBeenCalled()
})

it('releases the actual timeline consumer when the mounted Assistant closes', async () => {
  const { api } = executionFixture([conversation('a', '原会话')])
  api.releaseTimeline = vi.fn(async () => {})
  const view = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(api.timeline).toHaveBeenCalledWith('a', expect.any(String)))
  const consumer = vi.mocked(api.timeline).mock.calls[0]![1]!
  view.unmount()
  expect(api.releaseTimeline).toHaveBeenCalledWith('a', consumer)
})

it.each(['editor', 'document', 'search'] as const)('does not steal focus after a new %s action during a conversation switch', async target => {
  const next = conversation('b', '乙会话', '乙草稿')
  const { api, state } = executionFixture([conversation('a', '甲会话'), next])
  const delayed = deferred<ConversationRecord>()
  vi.mocked(api.conversation).mockImplementation(async (_, id) => id === 'b' ? delayed.promise : state.get(id) ?? null)
  let navigation = 'page-1'
  render(<><input aria-label="文档编辑" autoFocus />
    <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
      captureDocuments={async () => []} captureNavigationIdentity={() => navigation} prepareSend={async () => true} /></>)
  const editor = screen.getByLabelText('文档编辑')
  const button = await screen.findByRole('button', { name: '乙会话' })
  await waitFor(() => expect(button).toBeEnabled())
  expect(editor).toHaveFocus()
  const search = screen.getByLabelText('搜索会话')
  if (target === 'search') {
    search.focus()
    fireEvent.change(search, { target: { value: '乙' } })
    fireEvent.keyDown(search, { key: 'Enter' })
  } else {
    button.focus()
    fireEvent.click(button)
  }
  await waitFor(() => expect(api.conversation).toHaveBeenCalledWith('workspace', 'b'))
  if (target === 'editor') editor.focus()
  if (target === 'document') navigation = 'page-2'
  if (target === 'search') fireEvent.change(search, { target: { value: '甲' } })
  await act(async () => delayed.resolve(next))
  const composer = screen.getByLabelText('给果铃AI发消息')
  expect(composer).toHaveValue('乙草稿')
  expect(composer).not.toHaveFocus()
  if (target === 'editor') expect(editor).toHaveFocus()
  if (target === 'search') expect(search).toHaveFocus()
})

it('does not pin or save a late current-document capture into a different conversation', async () => {
  const { api, state } = executionFixture([conversation('a', '原会话', '原稿'), conversation('b', '新会话', '另一稿')])
  const incoming = deferred<any>()
  const capture = vi.fn(async (_writable: boolean, _prepare?: boolean) => [])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={capture} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('原稿'))
  await waitFor(() => expect(capture).toHaveBeenCalledWith(true, false))
  capture.mockClear()
  capture.mockImplementationOnce(() => incoming.promise)
  fireEvent.click(screen.getByRole('button', { name: '添加' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '引用当前文档' }))
  expect(capture).toHaveBeenCalledExactlyOnceWith(true, false)
  fireEvent.click(screen.getByRole('button', { name: '新会话' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一稿'))
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '另一稿的新输入' } })
  await act(async () => incoming.resolve([{ documentId: 'original-document', epoch: 'epoch-a', revision: 1, displayLabel: '文档', writable: [{ kind: 'document' }] }]))
  expect(screen.queryByRole('button', { name: /移除引用.*文档/ })).toBeNull()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一稿的新输入')
  expect(state.get('a')!.frozenContextRefs).toEqual([])
  expect(state.get('b')!.frozenContextRefs).toEqual([])
  expect(vi.mocked(api.draft).mock.calls.flatMap(([input]) => input.documents)).toEqual([])
  expect(api.send).not.toHaveBeenCalled()
})

it('retains numbered region drafts across page and conversation switches, consumes them once and reuses a historical picture', async () => {
  const a = conversation('a', '两页', '①与②对比③')
  const viewport = { width: 800, height: 450 }, crop = { x: 20, y: 15, width: 30, height: 60 }
  a.inputAttachments = [1, 2, 3].map(number => ({
    attachmentId: 'image-' + number, representationId: 'picture', delivery: 'inline',
    region: { id: 'mark-' + number, number, capturedAt: 1, mode: 'rectangle', pageName: '标题' + number, page: number,
      documentId: 'glx', revision: 1, surfaceId: 'page-' + number, viewport, crop, candidates: [] },
  }))
  const { api, state } = executionFixture([a, conversation('b', '另外一份', '不要改')])
  vi.stubGlobal('desktopAPI', { attachments: {} })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: '固定引用 ①' }))
  fireEvent.click(screen.getByRole('button', { name: '移除选区 ②' }))
  expect(screen.getByText('② 缺少选区')).toBeVisible()
  const marked = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '给果铃AI发消息' })
  expect(marked.value.slice(marked.selectionStart, marked.selectionEnd)).toBe('②')
  await waitFor(() => expect(state.get('a')!.inputAttachments.map(r => r.region?.number)).toEqual([1, 3]))
  fireEvent.click(screen.getByRole('button', { name: '另外一份' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('不要改'))
  expect(screen.queryByRole('button', { name: '取消固定 ①' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '两页' }))
  expect(await screen.findByRole('button', { name: '取消固定 ①' })).toBeVisible()
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '给果铃AI发消息' })
  fireEvent.click(screen.getByRole('button', { name: '② 缺少选区' }))
  expect(input).toHaveFocus()
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('②')
  expect(input).toHaveValue('①与②对比③')
  fireEvent.change(input, { target: { value: '参考①修改③' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  const reuse = await screen.findByRole('button', { name: '再引用 ③ 标题3' })
  expect(api.send).toHaveBeenCalledOnce()
  const sent = vi.mocked(api.send).mock.calls[0]![0]
  expect(sent.attachments?.map(r => r.region?.number)).toEqual([1, 3])
  expect(state.get('a')!.inputAttachments).toHaveLength(0)
  fireEvent.click(reuse)
  await waitFor(() => expect(state.get('a')!.inputAttachments[0]?.region).toMatchObject({ number: 1, originMessage: sent.submissionId, surfaceId: 'page-3' }))
  expect(state.get('b')!.inputDraft).toBe('不要改')
  expect(api.send).toHaveBeenCalledOnce()
})

it.each(['active', 'away', 'returned'])('keeps a new capture separate from the older failed turn restored while it is pending (%s)', async phase => {
  const { api, emit, state } = executionFixture([conversation('a', '原会话'), conversation('b', '另一会话', '不要改')])
  const result = deferred<{ bytes: Uint8Array; region: VisualRegion }>()
  const viewport = { width: 800, height: 450 }, crop = { x: 20, y: 15, width: 30, height: 60 }
  const region: VisualRegion = { mode: 'rectangle', viewport, crop, candidates: [], capturedAt: 1 }
  const capture = vi.spyOn(RegionDraftModel.prototype, 'mount')
  vi.stubGlobal('desktopAPI', { attachments: { receive: vi.fn(async () => ({ id: 'new', representations: [{ id: 'rep', kind: 'image' }] })) } })
  try {
    render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
    await waitFor(() => expect(capture).toHaveBeenCalled())
    const active = capture.mock.contexts.at(-1) as RegionDraftModel
    act(() => active.capture({ id: 'new-picture', delivery: 'image', result: result.promise }))
    if (phase !== 'active') {
      fireEvent.click(screen.getByRole('button', { name: '另一会话' }))
      await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('不要改'))
    }
    const stale = state.get('a')!
    state.set('a', { ...stale, inputDraft: '旧内容①', revision: stale.revision + 1, attachmentIds: ['old'], inputAttachments: [
      { attachmentId: 'old', representationId: 'rep', delivery: 'inline', region: { ...region, id: 'old-picture', number: 1 } },
    ] })
    if (phase === 'active') {
      vi.mocked(api.conversation).mockClear()
      const ended = streamEvent(1, '', 'old-run')
      vi.mocked(api.events).mockResolvedValueOnce({ events: [ended], cursor: 1, hasMore: false })
      await act(async () => emit(ended))
      await waitFor(() => expect(api.conversation).toHaveBeenCalled())
    } else if (phase === 'returned') {
      fireEvent.click(screen.getByRole('button', { name: '原会话' }))
      await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue(''))
    }
    await act(async () => result.resolve({ bytes: new Uint8Array([1]), region }))
    await waitFor(() => expect(state.get('a')!.inputAttachments.map(ref => [ref.attachmentId, ref.region?.number])).toEqual([['new', 1]]))
    expect(state.get('a')!.inputDraft).toBe('')
    expect(state.get('b')!.inputDraft).toBe('不要改')
  } finally { capture.mockRestore() }
})

async function switchDuringIntake(pair = false) {
  const { api, state } = executionFixture([conversation('a', '原会话', '原稿'), conversation('b', '另一会话', '另一稿'), conversation('c', '第三会话', '第三稿')])
  const snapshot = { id: 'snap', name: '材料.txt', gaps: [], source: { kind: 'drop' }, representations: [{ id: 'text', kind: 'text' }] }
  const second = { ...snapshot, id: 'second', name: '附件二.txt' }
  const incoming = deferred<typeof snapshot>(), later = deferred<typeof snapshot>()
  const listeners = new Set<unknown>()
  const attachments = {
    receive: vi.fn(({ name }: { name: string }) => name === second.name ? later.promise : incoming.promise),
    snapshot: vi.fn(async (id: string) => id === second.id ? second : snapshot), cancel: vi.fn(async () => {}),
    subscribeProgress: (listener: unknown) => { listeners.add(listener); return () => listeners.delete(listener) },
  }
  vi.stubGlobal('desktopAPI', { attachments })
  const view = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const input = () => screen.getByRole('textbox', { name: '给果铃AI发消息' })
  const select = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  await waitFor(() => expect(input()).toHaveValue('原稿'))
  const files = [new File(['材料'], snapshot.name)]
  if (pair) files.push(new File(['附件二'], second.name))
  fireEvent.drop(input(), { dataTransfer: { files, getData: () => '' } })
  await waitFor(() => expect(attachments.receive).toHaveBeenCalledTimes(files.length))
  select('另一会话')
  await waitFor(() => expect(input()).toHaveValue('另一稿'))
  const finish = () => act(async () => incoming.resolve(snapshot))
  return { api, state, view, input, select, finish, listeners, attachments, finishSecond: () => act(async () => later.resolve(second)) }
}

it('opens the target after intake queued during the departing draft save and keeps the attachment on blur', async () => {
  const { api, state, input, select, finish } = await switchDuringIntake()
  const leaving = deferred<void>()
  const write = vi.mocked(api.draft).getMockImplementation()!
  vi.mocked(api.draft).mockImplementationOnce(async request => { await leaving.promise; return write(request) })
  fireEvent.change(input(), { target: { value: '另一稿改字' } })
  select('原会话')
  await waitFor(() => expect(api.draft).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'b' })))
  await finish()
  await act(async () => leaving.resolve())
  await waitFor(() => expect(input()).toHaveValue('原稿'))
  expect(await screen.findByLabelText('移除附件 材料.txt')).toBeVisible()
  fireEvent.change(input(), { target: { value: '原稿改字' } })
  fireEvent.blur(input())
  await waitFor(() => expect(state.get('a')).toMatchObject({ inputDraft: '原稿改字', inputAttachments: [{ attachmentId: 'snap' }] }))
  expect(state.get('b')).toMatchObject({ inputDraft: '另一稿改字', inputAttachments: [] })
})

it('merges intake during the target read before blur and preserves edits made before the attachment ACK', async () => {
  const { api, state, input, select, finish } = await switchDuringIntake()
  const reading = deferred<void>(), saving = deferred<void>()
  const read = vi.mocked(api.conversation).getMockImplementation()!, write = vi.mocked(api.draft).getMockImplementation()!
  const started = vi.fn()
  vi.mocked(api.conversation).mockImplementation(async (space, id) => {
    const snapshot = await read(space, id)
    if (id === 'a' && !started.mock.calls.length) { started(); await reading.promise }
    return snapshot
  })
  vi.mocked(api.draft).mockImplementationOnce(async request => { await saving.promise; return write(request) })
  select('原会话')
  await waitFor(() => expect(started).toHaveBeenCalled())
  await finish()
  await act(async () => reading.resolve())
  await waitFor(() => expect(input()).toHaveValue('原稿'))
  fireEvent.change(screen.getByLabelText('材料.txt用途'), { target: { value: 'target' } })
  fireEvent.change(input(), { target: { value: '正在修改' } })
  fireEvent.blur(input())
  await act(async () => saving.resolve())
  await waitFor(() => expect(state.get('a')).toMatchObject({ inputDraft: '正在修改', inputAttachments: [{ attachmentId: 'snap', role: 'target' }] }))
  expect(screen.getByLabelText('材料.txt用途')).toHaveValue('target')
  expect(state.get('b')!.inputAttachments).toEqual([])
})

it('persists failed background intake before its next sibling without reversing their order', async () => {
  const { api, state, select, finish, finishSecond } = await switchDuringIntake(true)
  vi.mocked(api.draft).mockRejectedValueOnce(new Error('写入中断'))
  await finish()
  expect(state.get('a')!.inputAttachments).toEqual([])
  await finishSecond()
  expect(state.get('a')!.inputAttachments.map(ref => ref.attachmentId)).toEqual(['snap', 'second'])
  expect(screen.queryByText('原会话的附件草稿未保存，请返回该会话重试。')).toBeNull()
  expect(state.get('b')!.inputAttachments).toEqual([])
  select('原会话')
  await screen.findByLabelText('移除附件 材料.txt')
  expect(screen.getAllByLabelText(/\.txt用途$/).map(field => field.getAttribute('aria-label')))
    .toEqual(['材料.txt用途', '附件二.txt用途'])
})

it.each(['away', 'leaving'])('keeps a background attachment available in its original draft after a failed draft write (%s)', async mode => {
  const { api, state, input, select, finish } = await switchDuringIntake()
  vi.mocked(api.draft).mockRejectedValueOnce(new Error('写入中断'))
  if (mode === 'leaving') {
    select('原会话')
    await waitFor(() => expect(input()).toHaveValue('原稿'))
    const leaving = deferred<void>(), read = vi.mocked(api.conversation).getMockImplementation()!
    vi.mocked(api.conversation).mockImplementationOnce(async (space, id) => { await leaving.promise; return read(space, id) })
    select('另一会话')
    await finish()
    await act(async () => leaving.resolve())
    await waitFor(() => expect(input()).toHaveValue('另一稿'))
  } else {
    await finish()
    expect(await screen.findByText('原会话的附件草稿未保存，请返回该会话重试。')).toBeVisible()
  }
  expect(state.get('a')!.inputAttachments).toEqual([])
  select('原会话')
  await waitFor(() => expect(input()).toHaveValue('原稿'))
  expect(await screen.findByLabelText('移除附件 材料.txt')).toBeVisible()
  fireEvent.change(input(), { target: { value: '补充说明' } })
  fireEvent.blur(input())
  await waitFor(() => expect(state.get('a')).toMatchObject({ inputDraft: '补充说明', inputAttachments: [{ attachmentId: 'snap' }] }))
  expect(state.get('b')).toMatchObject({ inputDraft: '另一稿', inputAttachments: [] })
})

it('retains only busy background composers through the last draft write, then reopens from the saved record', async () => {
  const { api, view, input, select, finish, listeners, attachments } = await switchDuringIntake()
  const composers = () => view.container.querySelectorAll('.attachment-composer')
  expect(listeners.size).toBe(2)
  select('第三会话')
  await waitFor(() => expect(input()).toHaveValue('第三稿'))
  expect(listeners.size).toBe(2)
  expect(composers()).toHaveLength(2)
  const saving = deferred<void>(), write = vi.mocked(api.draft).getMockImplementation()!
  vi.mocked(api.draft).mockImplementationOnce(async request => { await saving.promise; return write(request) })
  await finish()
  expect(api.draft).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'a', attachments: [expect.objectContaining({ attachmentId: 'snap' })] }))
  expect(listeners.size).toBe(2)
  await act(async () => saving.resolve())
  await waitFor(() => expect(listeners.size).toBe(1))
  expect(composers()).toHaveLength(1)
  select('原会话')
  expect(await screen.findByLabelText('移除附件 材料.txt')).toBeVisible()
  expect(attachments.snapshot).toHaveBeenCalledWith('snap')
  expect(attachments.cancel).not.toHaveBeenCalled()
  expect(listeners.size).toBe(1)
  view.unmount()
  expect(listeners.size).toBe(0)
})

it('finishes attachment intake in the original conversation after switching, keeping both text drafts', async () => {
  const { api, state } = executionFixture([conversation('a', '原会话', '原稿'), conversation('b', '新会话', '另一稿')])
  const incoming = deferred<any>()
  const prior = window.desktopAPI
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { ...prior, attachments: {
    receive: vi.fn(() => incoming.promise), snapshot: vi.fn(async () => ({ id: 'snap', name: '材料.txt', gaps: [], source: { kind: 'drop' }, representations: [{ id: 'text', kind: 'text' }] })),
    release: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
  } } })
  try {
    render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
    const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
    fireEvent.change(input, { target: { value: '原稿的新输入' } })
    fireEvent.drop(input, { dataTransfer: { files: [new File(['材料'], '材料.txt')], getData: () => '' } })
    await waitFor(() => expect(window.desktopAPI!.attachments!.receive).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: '新会话' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一稿'))
    fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '另一稿的新输入' } })
    await act(async () => incoming.resolve({ id: 'snap', name: '材料.txt', gaps: [], source: { kind: 'drop' }, representations: [{ id: 'text', kind: 'text' }] }))
    await waitFor(() => expect(state.get('a')!.inputAttachments).toHaveLength(1))
    expect(state.get('a')!.inputDraft).toBe('原稿的新输入')
    expect(state.get('b')!.inputAttachments).toEqual([])
    expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一稿的新输入')
    expect(window.desktopAPI!.attachments!.cancel).not.toHaveBeenCalled()
  } finally { Object.defineProperty(window, 'desktopAPI', { configurable: true, value: prior }) }
})
const streamEvent = (sequence: number, text: string, endedRun?: string): ExecutionEvent => ({
  conversationId: 'a', taskId: endedRun ?? 'task', runId: endedRun ?? 'run', time: sequence, source: 'builtin',
  eventId: `event-${sequence}`, sequence, itemId: endedRun ? 'end' : 'answer', type: endedRun ? 'run.end' : 'text',
  update: endedRun ? 'snapshot' : 'append', data: endedRun ? { status: 'failed' } : { text },
})

it('shows a late preview error with its own saved version, then keeps it only in that preview history', async () => {
  const original = conversation('a', '预览实测')
  original.runIndex.builtinRunIds.push('run')
  const { api, emit } = executionFixture([original])
  const current = run('a')
  const identity = { sessionId: 'first', documentId: 'doc', epoch: 'original', revision: 3 }
  current.documentPaths = { doc: 'D:/workspace/page.html' }
  current.previewDeltas = [{ ...identity, at: 1000, kind: 'opened', text: '已观察当前预览' }]
  const tool = { state: 'returned' as const, providerCallId: 'fixture', requestId: 'request' }
  current.tools = [
    { ...tool, callId: 's', call: { name: 'file.save', input: {} }, result: { kind: 'read', data: {
      documentId: 'doc', epoch: 'original', status: 'saved', savedRevision: 3, currentRevision: 3, dirty: false } } },
    { ...tool, callId: 'v', call: { name: 'view.check', input: {} }, result: { kind: 'read', data: { check: { steps: [
      { target: { label: '继续' }, result: { kind: 'read', data: {
        get imageDataUrl() { throw new Error('a preview refresh should never read retained pixels') },
        actionReceipt: { operationId: 'click',
        dispatch: 'dispatched', application: 'applied', goal: 'unverified' } } } },
    ] } } } },
  ]
  api.runDisplay = vi.fn(async () => structuredClone(executionDisplay(current)))
  const refresh = async () => {
    const sequence = ++current.version
    await act(async () => emit({ ...streamEvent(sequence, ''), itemId: 'preview-live', type: 'run.state', data: { label: '观察更新' } }))
  }
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const panel = await screen.findByRole('region', { name: '预览记录' })
  expect(panel).toHaveTextContent('page.html · 版本 3')
  expect(panel).toHaveTextContent('此版已保存')
  const reads = vi.mocked(api.submissions).mock.calls.length
  current.previewDeltas.push(
    { ...identity, at: 2950, kind: 'change', text: '确认窗口已打开', operationId: 'click' },
    { ...identity, at: 3000, kind: 'error', text: '读取数据失败', operationId: 'click' })
  await refresh()
  expect(panel).toHaveTextContent('观察到的变化 · 确认窗口已打开')
  expect(panel).toHaveTextContent('“继续”操作已发出，结果未验证')
  expect(within(panel).getByRole('alert')).toHaveTextContent('预览异常 · 读取数据失败')
  fireEvent.click(within(panel).getByRole('button', { name: '关闭预览异常' }))
  current.previewDeltas.push({ ...identity, at: 3300, kind: 'closed', text: '观察结束' })
  await refresh()
  expect(panel).toHaveTextContent('观察截至')
  expect(within(panel).queryByRole('alert')).toBeNull()
  expect(panel.querySelector('details')).toHaveTextContent('读取数据失败')
  current.previewDeltas.push({ ...identity, sessionId: 'second', epoch: 'new', at: 3600, kind: 'opened', text: '另一次预览' })
  await refresh()
  expect(panel).toHaveTextContent('此版保存未确认')
  expect(panel).not.toHaveTextContent('此版已保存')
  expect(within(panel).queryByRole('alert')).toBeNull()
  expect(panel.querySelector('details')).toHaveTextContent('读取数据失败')
  expect(api.submissions).toHaveBeenCalledTimes(reads)
  expect(api.runDisplay).toHaveBeenCalledWith(current.runId)
  expect(api.run).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it('keeps an earlier preview fault out of the latest action even without a new DOM event', async () => {
  const original = conversation('a', '连续操作')
  original.runIndex.builtinRunIds.push('run')
  const { api, emit } = executionFixture([original])
  const current = run('a')
  const identity = { documentId: 'doc', epoch: 'original', revision: 2, bindingVersion: 1 }
  const preview = { ...identity, sessionId: 'same-preview' }
  current.previewDeltas = [
    { ...preview, at: 100, kind: 'opened', text: '第 1 页' },
    { ...preview, at: 240, kind: 'change', operationId: 'previous', text: '第一次变化' },
    { ...preview, at: 300, kind: 'error', operationId: 'previous', text: '第一次异常' },
  ]
  const step = (label: string, callId: string, receiptTime: number, goal: string): ExecutionRunRecord['tools'][number] => {
    const data = { identity, actionReceipt: { operationId: callId, dispatch: 'dispatched', application: 'applied', goal } }
    return { state: 'returned', providerCallId: callId, callId, requestId: 'rq', receiptTime,
      call: { name: 'view.check', input: {} }, result: { kind: 'read', data: { ...data,
        check: { steps: [{ target: { label }, result: { kind: 'read', data } }] } } } }
  }
  current.tools = [step('第一次', 'previous', 220, 'achieved')]
  vi.mocked(api.run).mockImplementation(async () => structuredClone(current))
  api.browserControl = vi.fn(async () => ({ state: 'stopped' as const }))
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const panel = await screen.findByRole('region', { name: '预览记录' })
  expect(within(panel).getByRole('alert')).toHaveTextContent('第一次异常')
  const statusReads = vi.mocked(api.browserControl).mock.calls.length
  current.tools.push(step('第二次', 'current', 500, 'unverified'))
  await act(async () => emit({ ...streamEvent(++current.version, ''), itemId: 'current', type: 'tool', data: { toolName: 'view.check', status: 'completed' } }))
  expect(panel).toHaveTextContent('“第二次”操作已发出，结果未验证')
  expect(panel).not.toHaveTextContent('这一步符合预期')
  expect(panel.querySelector('.execution-timeline__preview-change')).toBeNull()
  expect(within(panel).queryByRole('alert')).toBeNull()
  current.previewDeltas.push({ ...preview, at: 550, kind: 'change', operationId: 'current', text: '第二次变化' })
  await act(async () => emit({ ...streamEvent(++current.version, ''), itemId: 'preview-live', type: 'run.state' }))
  expect(panel.querySelector('.execution-timeline__preview-change')).toHaveTextContent('第二次变化')
  expect(within(panel).queryByRole('alert')).toBeNull()
  expect(panel.querySelector('details')).toHaveTextContent('第一次异常')
  expect(api.browserControl).toHaveBeenCalledTimes(statusReads)
  expect(api.send).not.toHaveBeenCalled()
})

it('keeps queued intake and unsaved text on the original workspace after the view changes', async () => {
  const { api, state } = executionFixture([conversation('a', '原会话', '原稿')])
  const intake = deferred<any>(), queued = deferred<void>()
  const write = api.draft
  vi.mocked(api.draft).mockImplementationOnce(async input => { await queued.promise; return write(input) })
  const other = { ...workspace, workspaceId: 'other', rootPath: 'C:/other' }
  const otherConversation = { ...conversation('b', '其他工作空间', '另一稿'), workspaceId: 'other' }
  state.set('b', otherConversation)
  vi.mocked(api.workspace).mockImplementation(async root => root === other.rootPath ? { workspace: other, conversations: [otherConversation] } : { workspace, conversations: [state.get('a')!] })
  const prior = window.desktopAPI
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { ...prior, attachments: {
    receive: vi.fn(() => intake.promise), snapshot: vi.fn(async () => ({ id: 'snap', name: '材料.txt', gaps: [], source: { kind: 'drop' }, representations: [{ id: 'text', kind: 'text' }] })), release: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
  } } })
  try {
    const handle = createRef<ExecutionAssistantHandle>()
    const props = { api, settingsAPI: settingsFixture(false), captureDocuments: async () => [], prepareSend: async () => true }
    const view = render(<ExecutionAssistant ref={handle} root={workspace.rootPath} {...props} />)
    const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
    fireEvent.change(input, { target: { value: '切换前未保存文字' } })
    fireEvent.drop(input, { dataTransfer: { files: [new File(['材料'], '材料.txt')], getData: () => '' } })
    await waitFor(() => expect(window.desktopAPI!.attachments!.receive).toHaveBeenCalled())
    let preservation!: Promise<unknown>
    act(() => { preservation = handle.current!.preserveDraft() })
    await waitFor(() => expect(api.draft).toHaveBeenCalled())
    await act(async () => intake.resolve({ id: 'snap', name: '材料.txt', gaps: [], source: { kind: 'drop' }, representations: [{ id: 'text', kind: 'text' }] }))
    view.rerender(<ExecutionAssistant ref={handle} root={other.rootPath} {...props} />)
    await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一稿'))
    await act(async () => { queued.resolve(); await preservation })
    await waitFor(() => expect(state.get('a')!.inputAttachments).toHaveLength(1))
    expect(state.get('a')!.inputDraft).toBe('切换前未保存文字')
    expect(state.get('b')!.inputDraft).toBe('另一稿')
    expect(state.get('b')!.inputAttachments).toEqual([])
  } finally { Object.defineProperty(window, 'desktopAPI', { configurable: true, value: prior }) }
})

it('retains a background failed authorized attachment job and its grant so returning allows retry without re-selecting', async () => {
  const convA = conversation('a', '会话甲', '甲')
  const convB = conversation('b', '会话乙', '乙')
  const { api } = executionFixture([convA, convB])
  let rejectIntake!: (reason: Error) => void
  const receiveGranted = vi.fn(() => new Promise<any>((_resolve, reject) => { rejectIntake = reject }))
  const release = vi.fn(async () => {})
  const prior = window.desktopAPI
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { ...prior, attachments: {
    select: vi.fn(async () => [{ name: '授权材料.pdf', authorizationId: 'grant-1' }]),
    receiveGranted,
    receive: vi.fn(),
    snapshot: vi.fn(async () => ({ id: 'snap-grant', name: '授权材料.pdf', gaps: [], source: { kind: 'file' }, representations: [{ id: 'text', kind: 'text' }] })),
    release,
    cancel: vi.fn(async () => {}),
  } } })
  try {
    render(<ExecutionAssistant root={workspace.rootPath} api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
    await screen.findByRole('textbox', { name: '给果铃AI发消息' })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '添加附件（图片或文档）' }))
    await waitFor(() => expect(receiveGranted).toHaveBeenCalledTimes(1))
    // Switch to conversation B while A's authorized attachment is preparing.
    fireEvent.click(screen.getByRole('button', { name: '会话乙' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('乙'))
    // Fail A's preparation while A is hidden.
    await act(async () => { rejectIntake(new Error('暂时无法读取')) })
    expect(release).not.toHaveBeenCalled()
    // Return to A and retry without selecting the file again.
    fireEvent.click(screen.getByRole('button', { name: '会话甲' }))
    const retry = await screen.findByRole('button', { name: '重试' })
    receiveGranted.mockResolvedValueOnce({ id: 'snap-grant', name: '授权材料.pdf', gaps: [], source: { kind: 'file' }, representations: [{ id: 'text', kind: 'text' }] })
    fireEvent.click(retry)
    await waitFor(() => expect(receiveGranted).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(release).toHaveBeenCalledWith(['grant-1']))
  } finally { Object.defineProperty(window, 'desktopAPI', { configurable: true, value: prior }) }
})

const settingsView = (configured: boolean): ExecutionSettingsView => ({
  secureStorageAvailable: true,
  modelFavorites: [],
  connections: configured ? [{ connection: { id: 'connection', revision: 1, provider: 'fixture-provider', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'teacher-account',
    auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'token-plan' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }, hasCredential: true, revoked: false }] : [],
  profile: { revision: 1, updatedAt: '2026-09-23T00:00:00.000Z', roles: { conversation: configured ? { connectionId: 'connection', model: 'fixture-model' } : null, vision: null, imageGenerate: null, imageEdit: null } },
})
const settingsFixture = (configured: boolean): ExecutionSettingsAPI => ({
  read: vi.fn(async () => settingsView(configured)),
  probeCapabilities: vi.fn(async () => { throw new Error('unused') }),
  saveConnection: vi.fn(async () => { throw new Error('unused') }), saveProfile: vi.fn(async () => { throw new Error('unused') }),
  setModelFavorite: vi.fn(async () => []),
  knownModels: vi.fn(async () => []),
  revokeConnection: vi.fn(async () => {}), discoverModels: vi.fn(async () => ({ connectionId: 'connection', connectionRevision: 1, models: [], capabilitiesVerified: false as const, source: 'live' as const, checkedAt: '2026-09-25T00:00:00.000Z' })),
  startOAuthLogin: vi.fn(async () => ({ loginId: 'login', status: 'pending' as const })),
  oauthLoginStatus: vi.fn(async () => ({ loginId: 'login', status: 'pending' as const })), cancelOAuthLogin: vi.fn(async () => {}),
})

function TestResources() {
  const layout = useWorkbenchLayoutPrefs()
  const props = {
    state: { workspace: 'C:/workspace', treeVersion: 0 },
    actions: { setSelectedDirectory: vi.fn() },
    operation: async ({ directory }: { directory: string }) => ({ entries: directory === 'C:/workspace'
      ? [{ path: 'C:/workspace/Unit', kind: 'directory', name: 'Unit' }] : [] }),
  } as unknown as LessonWorkspaceViewProps
  return <WorkspaceResources props={props} layout={layout} />
}

it('observes automatic references without draining inputs, but prepares them when sending', async () => {
  const { api } = executionFixture([conversation('observation', '引用观察')])
  const settingsAPI = settingsFixture(true)
  const drain = vi.fn(async () => {})
  const capture = vi.fn(async (_writable: boolean, prepare = true) => {
    if (prepare) await drain()
    return [{ documentId: 'document-a', epoch: 'epoch', revision: 1, writable: [{ kind: 'document' as const }] }]
  })
  const host = () => <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={(writable, prepare) => capture(writable, prepare)} prepareSend={async () => { await drain(); return true }} />
  const view = render(host())
  await waitFor(() => expect(capture).toHaveBeenCalledWith(true, false))
  view.rerender(host()) // The real host creates a new callback on document-view publication.
  await waitFor(() => expect(capture.mock.calls.length).toBeGreaterThan(1))
  expect(drain).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '修改当前稿' } })
  fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))
  await waitFor(() => expect(api.send).toHaveBeenCalled())
  expect(drain).toHaveBeenCalledTimes(1)
})

it('keeps middle and tail text flowing through notification bursts while an old failed run refreshes only once', async () => {
  const initial = conversation('a', '有失败历史的会话')
  const { api, emit } = executionFixture([initial])
  const historicalEnd = streamEvent(1, '', 'old-failure')
  const historicalRead = deferred<ConversationRecord | null>()
  const firstPage = deferred<Awaited<ReturnType<ExecutionDesktopAPI['events']>>>()
  const middlePage = deferred<Awaited<ReturnType<ExecutionDesktopAPI['events']>>>()
  vi.mocked(api.timeline).mockResolvedValue(foldExecutionEvents(emptyExecutionProjection('a'), [historicalEnd]))
  vi.mocked(api.conversation).mockImplementationOnce(() => historicalRead.promise)
  vi.mocked(api.events)
    .mockResolvedValueOnce({ events: [], cursor: 1, hasMore: false })
    .mockImplementationOnce(() => firstPage.promise)
    .mockImplementationOnce(() => middlePage.promise)
    .mockResolvedValueOnce({ events: [streamEvent(4, '尾段')], cursor: 4, hasMore: false })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(api.conversation).toHaveBeenCalledTimes(1))

  act(() => { for (let index = 0; index < 20; index += 1) emit(streamEvent(2, '首段')) })
  await waitFor(() => expect(api.events).toHaveBeenCalledTimes(2))
  await act(async () => firstPage.resolve({ events: [streamEvent(2, '首段')], cursor: 2, hasMore: false }))
  expect(screen.getByRole('article', { name: '回复' })).toHaveTextContent('首段')
  expect(api.events).toHaveBeenCalledTimes(3)
  act(() => { for (let index = 0; index < 20; index += 1) emit(streamEvent(4, '尾段')) })
  await act(async () => middlePage.resolve({ events: [streamEvent(3, '中段')], cursor: 3, hasMore: false }))
  expect(screen.getByRole('article', { name: '回复' })).toHaveTextContent('首段中段尾段')
  expect(vi.mocked(api.events).mock.calls.map(call => call[1])).toEqual([1, 1, 2, 3])
  expect(api.conversation).toHaveBeenCalledTimes(1) // The held terminal read did not block either text page.

  await act(async () => historicalRead.resolve(initial))
  expect(api.conversation).toHaveBeenCalledTimes(1) // Main answers that read with its final record; nothing is polled again.
  vi.mocked(api.events).mockResolvedValueOnce({ events: [streamEvent(5, '继续')], cursor: 5, hasMore: false })
  await act(async () => emit(streamEvent(5, '继续')))
  expect(screen.getByRole('article', { name: '回复' })).toHaveTextContent('首段中段尾段继续')
  expect(api.conversation).toHaveBeenCalledTimes(1)

  vi.mocked(api.events)
    .mockResolvedValueOnce({ events: [streamEvent(6, '补齐')], cursor: 6, hasMore: true })
    .mockRejectedValueOnce(new Error('A later page is temporarily unavailable'))
    .mockResolvedValueOnce({ events: [], cursor: 6, hasMore: false })
  await act(async () => emit(streamEvent(6, '补齐')))
  await act(async () => emit(streamEvent(6, '补齐')))
  expect(screen.getByRole('article', { name: '回复' })).toHaveTextContent('首段中段尾段继续补齐')
  expect(api.conversation).toHaveBeenCalledTimes(1)
})

it('refreshes new terminal messages without replacing local draft attachments, newer revisions, or another conversation', async () => {
  const initial = { ...conversation('a', '会话 A', '原草稿'), inputAttachments: [
    { attachmentId: '11111111-1111-4111-8111-111111111111', representationId: 'source' },
  ] }
  const { api, state, emit } = executionFixture([initial, conversation('b', '会话 B', '乙会话草稿')])
  const terminalReads = [deferred<ConversationRecord | null>(), deferred<ConversationRecord | null>(), deferred<ConversationRecord | null>()]
  let readIndex = 0, terminalReadPending = false
  vi.mocked(api.conversation).mockImplementation(async (_workspaceId, id) => {
    if (id === 'a' && terminalReadPending) { terminalReadPending = false; return terminalReads[readIndex++]!.promise }
    return structuredClone(state.get(id) ?? null)
  })
  const events: ExecutionEvent[] = []
  vi.mocked(api.events).mockImplementation(async (id, after = 0) => ({ events: events.filter(event => event.conversationId === id && event.sequence > after), cursor: id === 'a' ? events.length : 0, hasMore: false }))
  const ref = createRef<ExecutionAssistantHandle>()
  render(<ExecutionAssistant ref={ref} root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(api.events).toHaveBeenCalledTimes(1))
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  const end = (sequence: number) => { terminalReadPending = true; const event = streamEvent(sequence, '', `ended-${sequence}`); events.push(event); emit(event) }
  await act(async () => end(1))
  fireEvent.change(composer, { target: { value: '正在编辑的新草稿' } })
  const replied: ConversationRecord = { ...initial, revision: 2, inputDraft: '', inputAttachments: [], messages: [
    { messageId: 'reply', role: 'assistant', text: '任务回复', runId: 'ended-1', createdAt: 2, attachmentIds: [] },
  ] }
  state.set('a', replied)
  await act(async () => terminalReads[0]!.resolve(replied))
  expect(composer).toHaveValue('正在编辑的新草稿')
  await act(async () => ref.current!.preserveDraft())
  expect(api.draft).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 2,
    text: '正在编辑的新草稿', attachments: initial.inputAttachments }))

  await act(async () => end(2))
  fireEvent.change(composer, { target: { value: '第四版草稿' } })
  await act(async () => ref.current!.preserveDraft())
  const stale = structuredClone(state.get('a')!)
  fireEvent.change(composer, { target: { value: '第五版草稿' } })
  await act(async () => ref.current!.preserveDraft())
  await act(async () => terminalReads[1]!.resolve(stale))
  await act(async () => ref.current!.preserveDraft())
  expect(api.draft).toHaveBeenCalledTimes(3) // A late revision 4 must not replace already saved revision 5.
  expect(composer).toHaveValue('第五版草稿')

  await act(async () => end(3))
  fireEvent.click(screen.getByRole('button', { name: '会话 B' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('乙会话草稿'))
  await act(async () => terminalReads[2]!.resolve({ ...replied, revision: 6 }))
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('乙会话草稿')
  expect(screen.getByRole('button', { name: '会话 B' })).toHaveAttribute('aria-current', 'page')
})

it('preserves a focused unsent composer through the existing close handle and waits for its write', async () => {
  const { api, state } = executionFixture([conversation('a', '未发送要求')])
  const ref = createRef<ExecutionAssistantHandle>()
  render(<ExecutionAssistant ref={ref} root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).not.toBeDisabled())
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  input.focus()
  fireEvent.change(input, { target: { value: '保持焦点，关闭后还要继续写。' } })
  expect(input).toHaveFocus()
  await ref.current!.preserveDraft()
  expect(state.get('a')?.inputDraft).toBe('保持焦点，关闭后还要继续写。')
})

it('continues on a conversation revision Main wrote after a task ended instead of failing every later save and send', async () => {
  // Main writes the ended task's restored input and its reply after this view last read the record; Main refuses the older revision.
  const { api, state } = executionFixture([conversation('a', '会话 A', '继续')])
  const refusal = () => new Error(`消息尚未发送：${executionInputMessages['conversation-draft-changed'][0]}`)
  const draft = vi.mocked(api.draft).getMockImplementation()!, send = vi.mocked(api.send).getMockImplementation()!
  vi.mocked(api.draft).mockImplementation(input => draft(input).catch(() => { throw refusal() }))
  vi.mocked(api.send).mockImplementation(input => send(input).catch(() => { throw refusal() }))
  const reply = (revision: number) => state.set('a', { ...state.get('a')!, revision, messages: [...state.get('a')!.messages,
    { messageId: `reply-${revision}`, role: 'assistant' as const, text: '任务回复', runId: 'run', createdAt: revision, attachmentIds: [] }] })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const composer = () => screen.getByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(composer()).toHaveValue('继续'))
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  // The restored input sent unchanged is exactly the stored draft, so the same payload goes once more on the new revision.
  reply(2)
  fireEvent.keyDown(composer(), { key: 'Enter' })
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.send).mock.calls.map(([input]) => input.expectedRevision)).toEqual([1, 2])
  await waitFor(() => expect(screen.getByRole('button', { name: '新建会话' })).toBeEnabled())
  expect(composer()).toHaveValue('')
  // A new teacher draft is saved on the latest record instead of the older revision.
  reply(4)
  fireEvent.change(composer(), { target: { value: '新的问题' } })
  fireEvent.blur(composer())
  await waitFor(() => expect(state.get('a')!.inputDraft).toBe('新的问题'))
  expect(vi.mocked(api.draft).mock.calls.map(([input]) => input.expectedRevision)).toEqual([4])
  expect(screen.queryByRole('alert')).toBeNull()
})

it('labels a send Main refused before acceptance as not executed and keeps "unconfirmed" for an outcome it cannot read', async () => {
  const { api } = executionFixture([conversation('a', '会话 A')])
  vi.mocked(api.send).mockRejectedValue(new Error(`消息尚未发送：${executionInputMessages['vision-unsupported'][0]}`))
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  // The composer remounts once the conversation is loaded.
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBeEnabled())
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(composer, { target: { value: '这张图是什么？' } })
  fireEvent.keyDown(composer, { key: 'Enter' })
  const refused = await screen.findByRole('article', { name: '待处理消息' })
  await waitFor(() => expect(refused).toHaveTextContent('已拒绝，未执行'))
  expect(refused).toHaveTextContent('已确认不支持图片输入')
  expect(refused).not.toHaveTextContent('未确认执行器是否收到')
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(within(refused).getByText('查看未发送原因').closest('details')).not.toHaveAttribute('open')
  expect(within(refused).queryByRole('button', { name: '用同一提交确认' })).toBeNull()
  expect(composer).toHaveValue('这张图是什么？')
  // Only a send whose record cannot be read afterwards stays unknown and offers the same-submission confirmation.
  const unreachable = new Error('桌面功能暂时不可用。请重新启动编辑器后重试。')
  vi.mocked(api.send).mockRejectedValue(unreachable); vi.mocked(api.submission).mockRejectedValue(unreachable)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.keyDown(composer, { key: 'Enter' })
  await waitFor(() => expect(screen.getAllByRole('article', { name: '待处理消息' })).toHaveLength(2))
  const unknown = screen.getAllByRole('article', { name: '待处理消息' })[1]!
  await waitFor(() => expect(unknown).toHaveTextContent('未确认执行器是否收到'))
  expect(within(unknown).getByRole('button', { name: '用同一提交确认' })).toBeInTheDocument()
})

it('keeps the composer read-only while sending and does not restore the submitted text on blur', async () => {
  const { api, state } = executionFixture([conversation('a', '会话 A', '准备发送'), conversation('b', '会话 B')])
  const accept = vi.mocked(api.send).getMockImplementation()!
  const release = deferred<void>()
  vi.mocked(api.send).mockImplementationOnce(async input => {
    await release.promise
    return accept(input)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  composer.focus()
  fireEvent.keyDown(composer, { key: 'Enter' })
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(composer).toHaveAttribute('readonly')
  expect(screen.getByRole('button', { name: '会话 B' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '新建果铃AI会话' })).toBeDisabled()
  await act(async () => {
    fireEvent.blur(composer)
    release.resolve()
  })
  expect(composer).toHaveValue('')
  expect(state.get('a')?.messages).toHaveLength(1)
  expect(state.get('a')?.inputDraft).toBe('')
})

it.each(['lookup', 'reply'] as const)('keeps the next draft when %s confirms an earlier builtin send after a lost acknowledgement', async path => {
  const { api, state } = executionFixture([conversation('a', '会话 A'), conversation('b', '会话 B')])
  const accept = vi.mocked(api.send).getMockImplementation()!
  const lost = new Error('确认暂时不可用')
  let accepted: ExecutionSendResult
  vi.mocked(api.send).mockImplementationOnce(async input => {
    accepted = await accept(input)
    throw lost
  }).mockImplementation(async () => {
    if (path === 'lookup') throw lost
    return accepted
  })
  vi.mocked(api.submission).mockRejectedValueOnce(lost).mockImplementation(async () => accepted.submission)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  const composer = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(composer, { target: { value: '第一条已提交' } })
  fireEvent.keyDown(composer, { key: 'Enter' })
  const confirm = await screen.findByRole('button', { name: '用同一提交确认' })
  await waitFor(() => expect(confirm).toBeEnabled())
  fireEvent.change(composer, { target: { value: '保留这条未发草稿' } })
  // The lookup sees the new draft. A direct reply can arrive before blur has saved it.
  if (path === 'lookup') {
    fireEvent.blur(composer)
    await waitFor(() => expect(state.get('a')?.inputDraft).toBe('保留这条未发草稿'))
  }
  await act(async () => fireEvent.click(confirm))
  expect(api.submission).toHaveBeenCalledTimes(path === 'lookup' ? 2 : 1)
  const original = accepted!.submission.submissionId
  expect(vi.mocked(api.send).mock.calls.map(([input]) => input.submissionId)).toEqual([original, original])
  expect(composer).toHaveValue('保留这条未发草稿')
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '会话 B' })))
  expect(state.get('a')?.inputDraft).toBe('保留这条未发草稿')
})

it('lists a recovered card in its workspace without replacing the current composer', async () => {
  const { api, state } = executionFixture([conversation('a', '备课')])
  let recovered!: (id: string) => void
  const stop = vi.fn()
  api.subscribeElementDraftRecovered = listener => { recovered = listener; return stop }
  const view = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  const rail = within(screen.getByRole('complementary', { name: '会话列表' }))
  await rail.findByRole('button', { name: '备课' })
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(composer, { target: { value: '正在写的说明' } })
  const draft = conversation('card', '未发送的 AI 卡草稿 · 标题', '放大标题')
  state.set(draft.conversationId, draft)
  await act(async () => recovered('other'))
  expect(api.conversations).not.toHaveBeenCalled()
  await act(async () => recovered(workspace.workspaceId))
  expect(composer).toHaveValue('正在写的说明')
  await act(async () => fireEvent.click(rail.getByRole('button', { name: draft.title })))
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue(draft.inputDraft)
  expect(api.send).not.toHaveBeenCalled()
  view.unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it('keeps background run hints in the rail and picker across switches without loading each conversation', async () => {
  const { api, emit } = executionFixture([conversation('a', '湖岸观察'), conversation('b', '新会话', '乙组草稿')])
  const surface = { mode: 'home', composerRef: createRef<HTMLTextAreaElement>() } as WorkbenchSurface
  const view = (root: string) => <WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root={root} api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />
  </WorkbenchSurfaceContext.Provider>
  const mounted = render(view('C:/workspace'))
  const rail = within(screen.getByRole('complementary', { name: '会话列表' }))
  const original = await rail.findByRole('button', { name: '湖岸观察' })
  const state = (sequence: number, runId: string, data: ExecutionEvent['data']) =>
    act(() => emit({ ...streamEvent(sequence, ''), runId, itemId: 'run-state', type: 'run.state', data }))
  state(1, 'one', { status: 'running', phase: 'generating' })
  await act(async () => fireEvent.click(rail.getByRole('button', { name: '新会话' })))
  expect(original).toHaveAccessibleDescription('进行中')
  const reads = vi.mocked(api.run).mock.calls.length
  state(2, 'one', { status: 'waiting', phase: 'user' })
  expect(original).toHaveTextContent('等你处理')
  fireEvent.click(screen.getByRole('button', { name: '切换会话 · 新会话' }))
  const picker = within(screen.getByRole('dialog', { name: '切换会话' }))
  const item = picker.getByRole('button', { name: '湖岸观察' })
  expect(item).toHaveAccessibleDescription('等你处理')
  state(3, 'two', { status: 'running' })
  act(() => emit(streamEvent(4, '', 'one')))
  expect(item).toHaveAccessibleDescription('进行中')
  expect(api.run).toHaveBeenCalledTimes(reads)
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('乙组草稿')
  vi.mocked(api.workspace).mockResolvedValueOnce({
    workspace: { ...workspace, workspaceId: 'other' }, conversations: [{ ...conversation('other', '同名测试'), workspaceId: 'other' }],
  })
  mounted.rerender(view('C:/other'))
  expect(await rail.findByRole('button', { name: '同名测试' })).not.toHaveAttribute('aria-description')
  act(() => emit(streamEvent(5, '', 'two')))
  mounted.rerender(view('C:/workspace'))
  expect(await rail.findByRole('button', { name: '湖岸观察' })).not.toHaveAttribute('aria-description')
  expect(api.subscribe).toHaveBeenCalledTimes(1)
})

it('keeps a renamed conversation visible and returns focus when clearing a failed search', async () => {
  const { api } = executionFixture([conversation('a', '湖岸观察', '未发送的观察记录')])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const rail = within(screen.getByRole('complementary', { name: '会话列表' }))
  const trigger = await rail.findByRole('button', { name: '管理会话 湖岸观察' })
  const search = rail.getByRole('textbox', { name: '搜索会话' })
  fireEvent.change(search, { target: { value: '湖岸' } })
  fireEvent.click(trigger)
  fireEvent.click(rail.getByRole('menuitem', { name: '重命名' }))
  fireEvent.change(rail.getByRole('textbox', { name: '重命名 湖岸观察' }), { target: { value: '清晨调查' } })
  fireEvent.click(rail.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(api.renameConversation).toHaveBeenCalledOnce())
  expect(search).toHaveValue('')
  expect(rail.getByRole('button', { name: '清晨调查' })).toHaveAttribute('aria-current', 'page')
  await waitFor(() => expect(rail.getByRole('button', { name: '管理会话 清晨调查' })).toHaveFocus())
  fireEvent.change(search, { target: { value: '没有结果' } })
  fireEvent.click(rail.getByRole('button', { name: '清除搜索' }))
  expect(search).toHaveFocus()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('未发送的观察记录')
})

it('lets home users tell duplicate unsent conversations apart and close the correct management menu', async () => {
  const { api } = executionFixture([conversation('a', '新会话', '绘制路线'), conversation('b', '新会话', '准备地图')])
  const surface = { mode: 'home', hasDocument: false, section: null, composerRef: createRef<HTMLTextAreaElement>() } as WorkbenchSurface
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />
  </WorkbenchSurfaceContext.Provider>)
  const rail = within(screen.getByRole('complementary', { name: '会话列表' }))
  const rows = await rail.findAllByRole('button', { name: '新会话' })
  expect(rows[0]).toHaveTextContent('绘制路线')
  expect(rows[1]).toHaveTextContent('准备地图')
  const trigger = rail.getAllByRole('button', { name: '管理会话 新会话' })[0]
  fireEvent.click(trigger)
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(rail.queryByRole('menu')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '切换会话 · 新会话' }))
  const picker = within(screen.getByRole('dialog', { name: '切换会话' }))
  fireEvent.change(picker.getByRole('textbox', { name: '筛选会话' }), { target: { value: '地图' } })
  fireEvent.click(picker.getByRole('button', { name: '管理会话 新会话' }))
  fireEvent.click(picker.getByRole('menuitem', { name: '重命名' }))
  const field = picker.getByRole('textbox', { name: '重命名 新会话' })
  fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
  expect(field).toHaveFocus()
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(picker.queryByRole('textbox', { name: '重命名 新会话' })).toBeNull()
  fireEvent.click(picker.getByRole('button', { name: '新会话' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('准备地图'))
  expect(api.deleteConversation).not.toHaveBeenCalled()
  expect(api.renameConversation).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it('shows the specific reason Main gives when a blurred draft or a session rename is not saved', async () => {
  const { api } = executionFixture([conversation('a', '会话 A')])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBeEnabled())
  const draftRefusal = `草稿未保存：${executionInputMessages['attachment-unavailable'][0]}\n${executionInputMessages['attachment-unavailable'][1]}`
  vi.mocked(api.draft).mockRejectedValueOnce(new Error(draftRefusal))
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '要保留的草稿' } })
  fireEvent.blur(screen.getByRole('textbox', { name: '给果铃AI发消息' }))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(executionInputMessages['attachment-unavailable'][0]))
  expect(screen.getByRole('alert')).toHaveTextContent('草稿未保存')
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('要保留的草稿')
  vi.mocked(api.renameConversation).mockRejectedValueOnce(new Error('会话名称未保存：会话刚被另一项操作更新（例如任务结束时写入的回复），这次操作没有生效。\n请再操作一次，会按最新记录处理。'))
  fireEvent.click(screen.getByRole('button', { name: '管理会话 会话 A' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '重命名' }))
  fireEvent.change(screen.getByRole('textbox', { name: '重命名 会话 A' }), { target: { value: '新名称' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('会话刚被另一项操作更新'))
  expect(screen.getByRole('alert')).not.toHaveTextContent('请重试。')
})

it('restoring an old failed message keeps a different new draft until an explicit replacement choice', async () => {
  const { api } = executionFixture([conversation('a', '失败消息')])
  vi.mocked(api.submissions).mockResolvedValue([{ submissionId: '11111111-1111-4111-8111-111111111111', workspaceId: 'workspace', conversationId: 'a',
    state: 'failed', mode: 'queue', text: '旧要求', documents: [], attachments: [], createdAt: 1, updatedAt: 1,
    failure: { code: 'model-not-configured', message: '未连接' }, model: { provider: 'fixture', model: 'fixture', accountId: 'fixture', billing: 'unknown' } }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const restore = await screen.findByRole('button', { name: '恢复到输入框' })
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(input, { target: { value: '新要求要保留' } })
  fireEvent.click(restore)
  const conflict = await screen.findByRole('alertdialog', { name: '输入框已有另一份草稿' })
  expect(input).toHaveValue('新要求要保留')
  const user = userEvent.setup()
  const keep = within(conflict).getByRole('button', { name: '保留当前输入' })
  expect(keep).toHaveFocus()
  await user.tab({ shift: true })
  expect(within(conflict).getByRole('button', { name: '替换为这条消息' })).toHaveFocus()
  await user.tab()
  expect(keep).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(input).toHaveFocus()
  expect(input).toHaveValue('新要求要保留')
  fireEvent.click(restore)
  fireEvent.click(await screen.findByRole('button', { name: '保留当前输入' }))
  expect(input).toHaveValue('新要求要保留')
  fireEvent.click(restore)
  fireEvent.click(await screen.findByRole('button', { name: '替换为这条消息' }))
  expect(input).toHaveValue('旧要求')
  expect(input).toHaveFocus()
})

it('resumes whole pinned sources before reading badges and sending the next message', async () => {
  const recovered = { ...conversation('a', '课件', '继续制作'), frozenContextRefs: [
    { contextRefId: 'doc:file', documentId: 'doc', epoch: 'old', revision: 0, writeScope: [], pinned: true },
  ] }
  const { api } = executionFixture([recovered])
  let open = false
  api.prepareDocuments = async input => {
    if (!input.restorePins) return input.documents
    open = true
    return input.documents.map(document => ({ ...document, epoch: 'restored' }))
  }
  const readHead = vi.fn(async () => {
    if (!open) throw Error('未打开')
    return { documentId: 'doc', epoch: 'restored', revision: 0, binding: { kind: 'file', path: 'C:/workspace/值班条.txt' } }
  })
  vi.stubGlobal('desktopAPI', { documents: { readHead } })
  const prepareSend = vi.fn(async () => true)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={async () => []} prepareSend={prepareSend} />)
  await screen.findByRole('button', { name: /移除引用 值班条.txt/ })
  expect(screen.queryByText(/原文档尚未打开/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  const pins = [expect.objectContaining({ documentId: 'doc', epoch: 'restored', pinned: true, writable: [] })]
  expect(prepareSend).toHaveBeenCalledWith(pins, [])
  expect(vi.mocked(api.send).mock.calls[0]![0].documents).toEqual(pins)
})

it('restores only explicit pins and follows the live HTML selection when a previous document is closed', async () => {
  const previous = { contextRefId: 'old', documentId: 'old', epoch: 'old', revision: 1, writeScope: [] }
  const { api } = executionFixture([{ ...conversation('a', '跟随', '改成蓝色'), frozenContextRefs: [
    previous, { ...previous, documentId: 'other', contextRefId: 'other', pinned: false },
  ] }])
  const readHead = vi.fn(async (id: string) => {
    if (id !== 'lesson') throw Error('closed')
    return { documentId: id, epoch: 'live', revision: 2, binding: { kind: 'file', path: 'C:/workspace/动词.html' } }
  })
  vi.stubGlobal('desktopAPI', { documents: { readHead } })
  const captureDocuments = async () => [{ documentId: 'lesson', epoch: 'live', revision: 2, writable: [{ kind: 'document' as const }],
    htmlFocus: { element: { label: 'Types of Verbs', location: 'h1' } } }]
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={captureDocuments} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: /^固定 动词.html/ })
  expect(readHead.mock.calls.every(([id]) => id === 'lesson')).toBe(true)
  expect(screen.queryByText(/原文档尚未打开/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0]![0].documents).toMatchObject([{
    documentId: 'lesson', pinned: false, htmlFocus: { element: { label: 'Types of Verbs' } },
  }])
})

it('replaces a closed pin across document IDs without pinning the new selection or losing another pin', async () => {
  const { api } = executionFixture([{ ...conversation('a', '引用', '继续修改'), frozenContextRefs: ['closed', 'note'].map(id => ({
    contextRefId: id, documentId: id, epoch: 'e', revision: 1, writeScope: [], pinned: true,
  })) }])
  vi.stubGlobal('desktopAPI', { documents: { readHead: async (id: string) => {
    if (id === 'closed') throw Error('closed')
    return { documentId: id, epoch: 'e', revision: 1, binding: { kind: 'file', path: 'C:/workspace/' + id } }
  } } })
  let label = 'Types of Verbs'
  const captureDocuments = async () => [{ documentId: 'lesson', epoch: 'e', revision: 1, writable: [{ kind: 'document' as const }],
    htmlFocus: { page: { index: 0, count: 5, title: '课程导入' }, element: { label, location: label } } }]
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={captureDocuments} prepareSend={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: '重新引用当前选区' }))
  await waitFor(() => expect(screen.queryByText(/原文档尚未打开/)).toBeNull())
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('继续修改')
  expect(screen.getByRole('button', { name: /^取消固定 note/ })).toBeVisible()
  expect(screen.getByRole('button', { name: /^固定 lesson/ })).toBeVisible()
  label = '下一个标题'
  await act(async () => workbenchSelection.glxFocusChanged())
  await screen.findByLabelText(/切换引用范围：.*下一个标题/)
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0]![0].documents).toMatchObject([
    { documentId: 'note', pinned: true },
    { documentId: 'lesson', pinned: false, htmlFocus: { element: { label } } },
  ])
})

it('labels a recovered stale document reference and only refreshes it after explicit reselection', async () => {
  const recovered: ConversationRecord = { ...conversation('a', '恢复的草稿', '继续改这段文字'), frozenContextRefs: [{ contextRefId: 'old', pinned: true, documentId: 'doc', epoch: 'old-epoch', revision: 1, writeScope: [{ kind: 'document' }] }] }
  const { api } = executionFixture([recovered])
  vi.stubGlobal('desktopAPI', { documents: { read: vi.fn(async () => ({
    documentId: 'doc', epoch: 'new-epoch', revision: 2, binding: { kind: 'file', path: 'C:/workspace/reopened.html' },
    model: { kind: 'text', source: '<p>正文</p>', resources: { assets: {}, components: {} } },
  })) } })
  const captureDocuments = vi.fn(async () => [{ documentId: 'doc', epoch: 'new-epoch', revision: 2, writable: [{ kind: 'document' as const }] }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={captureDocuments} prepareSend={vi.fn(async () => true)} />)
  await screen.findByText(/原引用需要重新选择/)
  expect(captureDocuments).toHaveBeenCalledWith(true, false)
  expect(api.draft).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('继续改这段文字')
  fireEvent.click(screen.getByRole('button', { name: '重新引用当前文档' }))
  await waitFor(() => expect(api.draft).toHaveBeenCalledWith(expect.objectContaining({ text: '继续改这段文字', documents: [expect.objectContaining({ epoch: 'new-epoch', pinned: false })] })))
  await waitFor(() => expect(screen.queryByText(/原引用需要重新选择/)).toBeNull())
})

it('keeps a visible reference name current after save-as without rebinding the frozen reference', async () => {
  const { api } = executionFixture([{ ...conversation('renamed', '引用另存为'), frozenContextRefs: [
    { contextRefId: 'doc-rename:file', pinned: true, documentId: 'doc-rename', epoch: 'same-epoch', revision: 1, writeScope: [{ kind: 'document' }] },
  ] }])
  let notify!: (event: any) => void
  const snapshot = { documentId: 'doc-rename', epoch: 'same-epoch', revision: 1, binding: { kind: 'file', path: 'C:/workspace/原文件.glx' },
    model: { kind: 'text', source: '正文', resources: { assets: {}, components: {} } } }
  const read = vi.fn(async (_id: string) => snapshot)
  vi.stubGlobal('desktopAPI', { documents: { read, subscribe: (listener: typeof notify) => { notify = listener; return () => {} } } })
  const capture = vi.fn(async () => [{ documentId: snapshot.documentId, epoch: snapshot.epoch, revision: 1, writable: [{ kind: 'document' as const }] }])
  const settings = settingsFixture(false)
  const view = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settings} captureDocuments={capture} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: /移除引用 原文件.glx/ })
  await act(async () => notify({ type: 'changed', snapshot: { ...snapshot, binding: { kind: 'file', path: 'C:/workspace/另存为.glx' } } }))
  expect(screen.getByRole('button', { name: /移除引用 另存为.glx/ })).toBeInTheDocument()
  expect(screen.getByLabelText('另存为.glx')).toHaveAttribute('title', 'C:/workspace/另存为.glx')
  expect(api.draft).not.toHaveBeenCalled()
  await act(async () => notify({ type: 'closed', documentId: snapshot.documentId, epoch: snapshot.epoch }))
  expect(screen.getByRole('button', { name: /移除引用 另存为.glx/ })).toBeInTheDocument()
  expect(screen.getByText(/另存为.glx：原文档尚未打开/)).toBeInTheDocument()
  read.mockImplementation(async id => {
    if (id === snapshot.documentId) throw new Error('文档已关闭')
    return { ...snapshot, documentId: id, binding: { kind: 'file', path: 'C:/workspace/另一文档.txt' } }
  })
  view.rerender(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settings} captureDocuments={async () => [
    { documentId: 'another-document', epoch: snapshot.epoch, revision: 1, writable: [{ kind: 'document' }] },
  ]} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: /移除引用 另一文档.txt/ })
  expect(screen.getByRole('button', { name: /移除引用 另存为.glx/ })).toBeInTheDocument()
})

const queuedSubmission = (submissionId: string): ExecutionSubmissionRecord => ({
  submissionId, workspaceId: 'workspace', conversationId: 'a',
  state: 'queued', mode: 'queue', text: '已接收的要求', documents: [], attachments: [], createdAt: 1, updatedAt: 1,
  model: { provider: 'fixture', model: 'fixture', accountId: 'fixture', billing: 'unknown' },
})

it('folds only older known refusals after another send succeeds and keeps the draft available', async () => {
  const { api } = executionFixture([conversation('a', '继续核对')])
  const earlier: ExecutionSubmissionRecord = { ...queuedSubmission('earlier'), state: 'failed', text: '先查手写记录',
    failure: { code: 'not-accepted', message: '已拒绝，未执行：原选区已经变化。' } }
  vi.mocked(api.submissions).mockResolvedValue([
    { ...earlier, submissionId: 'recent', text: '新的拒绝', createdAt: 3, updatedAt: 3 },
    { ...queuedSubmission('accepted'), state: 'accepted', runId: 'run', createdAt: 2, updatedAt: 2 },
    { ...earlier, submissionId: 'unknown', text: '收到回复了吗', failure: { code: 'ack-unconfirmed', message: '未确认' } },
    earlier,
  ])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const older = await screen.findByText('之前未发送的消息（1）')
  expect(older.closest('details')).not.toHaveAttribute('open')
  expect(screen.getByText('新的拒绝')).toBeVisible()
  expect(screen.getByRole('button', { name: '用同一提交确认' })).toBeVisible()
  fireEvent.click(older)
  const previous = await screen.findByRole('article', { name: '之前未发送的消息' })
  expect(previous).toHaveTextContent('原选区已经变化')
  expect(within(previous).queryByRole('alert')).toBeNull()
  fireEvent.click(within(previous).getByRole('button', { name: '恢复到输入框' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('先查手写记录'))
  expect(api.send).not.toHaveBeenCalled()
})

it('recovers a document-close cancellation as a new draft without old or automatic write targets', async () => {
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'read-only')
  const { api } = executionFixture([conversation('a', '关文档后', '待写草稿')])
  const attachment = { attachmentId: '11111111-1111-4111-8111-111111111111', representationId: 'source', role: 'reference' as const }
  const closed: ExecutionSubmissionRecord = { ...queuedSubmission('closed'), text: '介绍水草', state: 'cancelled', permission: 'full',
    documents: [{ documentId: 'closed', epoch: 'then', revision: 1, pinned: true, writable: [{ kind: 'document' }] }],
    attachments: [attachment], failure: { code: 'document-close-cancelled', message: '已取消：关联文档正在关闭。' } }
  vi.mocked(api.submissions).mockResolvedValue([
    closed,
    { ...closed, submissionId: 'deleted', text: '已主动删除', failure: { code: 'cancelled-by-user', message: '已从队列移除。' } },
  ])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} prepareSend={async () => true}
    captureDocuments={async () => [{ documentId: 'another', epoch: 'now', revision: 1, writable: [{ kind: 'document' }] }]} />)
  const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  const history = await screen.findByText('文档关闭前未发送的消息（1）')
  expect(screen.queryByText('介绍水草')).toBeNull()
  fireEvent.click(history)
  const restore = await screen.findByRole('button', { name: '恢复到输入框' })
  expect(screen.queryByText('已主动删除')).toBeNull()
  fireEvent.click(restore)
  fireEvent.click(await screen.findByRole('button', { name: '保留当前输入' }))
  expect(input).toHaveValue('待写草稿')
  fireEvent.click(restore)
  fireEvent.click(await screen.findByRole('button', { name: '替换为这条消息' }))
  expect(input).toHaveValue('介绍水草')
  await waitFor(() => expect(history.closest('details')).not.toHaveAttribute('open'))
  expect(restore).not.toBeInTheDocument()
  expect(input).toHaveFocus()
  expect(api.deleteSubmission).not.toHaveBeenCalled()
  expect(api.resumeQueue).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '只列两种水草' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  const sent = vi.mocked(api.send).mock.calls[0]![0]
  expect(sent).toMatchObject({ text: '只列两种水草', permission: 'read-only', attachments: [attachment], documents: [], fileContext: { references: [] } })
  expect(sent.submissionId).not.toBe('closed')
  expect(sent.retryOfRunId).toBeUndefined()
})

it.each(['direct', 'return', 'retarget'])('keeps a closed document screenshot numbered as history when another picture is added (%s)', async mode => {
  const { api } = executionFixture([conversation('a', '补充参考图'), conversation('b', '另一个会话', '保留独立草稿')])
  const viewport = { width: 800, height: 450 }, crop = { x: 20, y: 15, width: 30, height: 60 }
  const region: VisualRegion = { mode: 'brush', viewport, crop, candidates: [], capturedAt: 1 }
  const closed: ExecutionSubmissionRecord = { ...queuedSubmission('closed'), text: '把①的标题左移，其他图片只参考', state: 'cancelled',
    documents: [{ documentId: 'old', epoch: 'then', revision: 1, pinned: true, writable: [{ kind: 'document' }] }],
    attachments: [{ attachmentId: 'first', representationId: 'rep', role: 'reference', delivery: 'inline',
      region: { ...region, id: 'original', number: 1, file: '旧稿.html', documentId: 'old', revision: 1,
        candidates: [{ kind: 'html', id: '#old', from: 0, to: 15 }] } }],
    failure: { code: 'document-close-cancelled', message: '已取消：关联文档正在关闭。' } }
  vi.mocked(api.submissions).mockImplementation(async ({ conversationId }) => conversationId === 'a' ? [closed] : [])
  vi.stubGlobal('desktopAPI', { attachments: { receive: async () => ({ id: 'second', representations: [{ id: 'rep', kind: 'image' }] }) } })
  const mounted = vi.spyOn(RegionDraftModel.prototype, 'mount')
  try {
    render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} prepareSend={async () => true}
      captureDocuments={async () => [{ documentId: 'another', epoch: 'now', revision: 1, writable: [{ kind: 'document' }] }]} />)
    fireEvent.click(await screen.findByText('文档关闭前未发送的消息（1）'))
    fireEvent.click(await screen.findByRole('button', { name: '恢复到输入框' }))
    expect(await screen.findByDisplayValue(closed.text)).toBeVisible()
    const draft = mounted.mock.contexts.at(-1) as RegionDraftModel
    expect(draft.slots.map(slot => slot.number)).toEqual([1])
    expect(screen.getByRole('group', { name: /选区 ① .*仅作画面参考/ })).toBeVisible()
    act(() => draft.capture({ id: 'extra', delivery: 'image', result: Promise.resolve({ bytes: new Uint8Array([1]), region }) }))
    await screen.findByRole('button', { name: '取消固定 ②' })
    if (mode !== 'direct') {
      fireEvent.click(screen.getByRole('button', { name: '另一个会话' }))
      await screen.findByDisplayValue('保留独立草稿')
      fireEvent.click(screen.getByRole('button', { name: '补充参考图' }))
      await screen.findByDisplayValue(closed.text)
      const useCurrent = await screen.findByRole('button', { name: '改用当前选择' })
      if (mode === 'retarget') fireEvent.click(useCurrent)
    }
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
    const sent = vi.mocked(api.send).mock.calls[0]![0]
    expect(sent.documents).toMatchObject(mode === 'retarget' ? [{ documentId: 'another', writable: [{ kind: 'document' }] }] : [])
    expect(sent).toMatchObject({ conversationId: 'a', text: closed.text, fileContext: { references: [] }, attachments: [
      { attachmentId: 'first', role: 'reference', region: { number: 1, originMessage: 'closed', file: '旧稿.html', candidates: [], crop } },
      { attachmentId: 'second', region: { number: 2 } },
    ] })
    expect(sent.attachments?.[0].region?.documentId).toBeUndefined()
  } finally { mounted.mockRestore() }
})

it('identifies restorable attachments in both the failed card and confirmation, without reading their bodies', async () => {
  const { api } = executionFixture([conversation('a', '旧稿恢复', '核对集合时间')])
  const snapshot = vi.fn(async (id: string) => {
    if (id === 'missing-id') throw new Error('unavailable')
    return { id, name: '北门集合表.txt' }
  })
  const readRepresentation = vi.fn()
  vi.stubGlobal('desktopAPI', { attachments: { snapshot, readRepresentation } })
  const old = { attachmentId: 'old-id', representationId: 'page-one' }
  vi.mocked(api.submissions).mockResolvedValue([
    { ...queuedSubmission('old'), text: '核对集合时间', state: 'failed', attachments: [
      old, { ...old, representationId: 'page-two' }, { attachmentId: 'missing-id', representationId: 'source', role: 'target' },
    ] },
    { ...queuedSubmission('accepted'), state: 'accepted', attachments: [{ ...old, attachmentId: 'accepted-id' }] },
  ])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const restore = await screen.findByRole('button', { name: '恢复到输入框' })
  const card = restore.closest('article')!
  await waitFor(() => expect(card).toHaveTextContent('北门集合表.txt'))
  fireEvent.click(restore)
  const dialog = await screen.findByRole('alertdialog', { name: '输入框已有另一份草稿' })
  for (const node of [card, dialog]) {
    expect(node).toHaveTextContent('核对集合时间')
    expect(node).toHaveTextContent('附件 2 个')
    expect(node).toHaveTextContent('北门集合表.txt')
    expect(node).toHaveTextContent('待处理附件')
    expect(node).not.toHaveTextContent('missing-id')
  }
  expect(snapshot.mock.calls.map(([id]) => id).sort()).toEqual(['missing-id', 'old-id'])
  expect(readRepresentation).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it.each(['send', 'submissions'] as const)('does not restore a queued card from a late %s after the same submission started', async late => {
  const original = conversation('a', '续作', '已接收的要求')
  const { api, emit } = executionFixture([original])
  const reply = deferred<ExecutionSendResult>(), list = deferred<ExecutionSubmissionRecord[]>()
  vi.mocked(api.send).mockReturnValueOnce(reply.promise)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  const queued = queuedSubmission(vi.mocked(api.send).mock.calls[0]![0].submissionId)
  const accepted: ExecutionSubmissionRecord = { ...queued, state: 'accepted', runId: 'run' }
  const conversationAfterSend = { ...original, revision: 2, inputDraft: '' }
  vi.mocked(api.submissions).mockReturnValueOnce(late === 'send' ? Promise.resolve([accepted]) : list.promise)
  await act(async () => emit({ ...streamEvent(1, ''), taskId: queued.submissionId, type: 'run.state', data: { status: 'running' } }))
  if (late === 'send') {
    expect(screen.queryByRole('article', { name: '待处理消息' })).toBeNull()
    await act(async () => reply.resolve({ conversation: conversationAfterSend, submission: queued }))
  } else {
    await act(async () => reply.resolve({ conversation: conversationAfterSend, submission: accepted, run: run('a') }))
    await act(async () => list.resolve([queued]))
  }
  expect(screen.queryByRole('article', { name: '待处理消息' })).toBeNull()
  expect(api.send).toHaveBeenCalledOnce()
})

it('keeps the new draft usable when a stale running snapshot arrives after stop', async () => {
  const original = conversation('a', '停止后继续输入')
  original.runIndex.builtinRunIds.push('run')
  const { api, emit } = executionFixture([original])
  const first = run('a')
  const late = deferred<ExecutionRunRecord>()
  vi.mocked(api.run).mockResolvedValueOnce(first).mockReturnValueOnce(late.promise)
  vi.mocked(api.stop).mockResolvedValueOnce({ ...first, status: 'stopped', version: 2 })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const stop = await screen.findByRole('button', { name: '停止当前' })
  await act(async () => emit({ ...streamEvent(1, ''), type: 'run.state', data: { status: 'retrying', phase: 'retry' } }))
  expect(api.run).toHaveBeenCalledTimes(2)
  stop.focus()
  fireEvent.click(stop)
  const send = await screen.findByRole('button', { name: '发送' })
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  expect(composer).not.toHaveAttribute('readonly')
  expect(composer).toHaveFocus()
  fireEvent.change(composer, { target: { value: '改下一处' } })
  await act(async () => late.resolve(first))
  expect(composer).toHaveValue('改下一处')
  expect(screen.queryByRole('button', { name: '停止当前' })).toBeNull()
  expect(api.send).not.toHaveBeenCalled()
  fireEvent.click(send)
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: '改下一处', conversationId: 'a' })
})

it('keeps the next run visible when stop-and-pause finishes after the queue advanced', async () => {
  const original = conversation('a', '停止并暂停')
  original.runIndex.builtinRunIds.push('run')
  const { api, emit } = executionFixture([original])
  const first = run('a'), queued = queuedSubmission('waiting'), pause = deferred<void>()
  const next = { ...run('a'), runId: 'next', createdAt: 2 }
  vi.mocked(api.run).mockImplementation(async id => id === 'next' ? next : first)
  vi.mocked(api.submissions).mockResolvedValue([queued])
  vi.mocked(api.pauseQueue).mockReturnValueOnce(pause.promise)
  vi.mocked(api.stop).mockResolvedValueOnce({ ...first, status: 'completed' })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: '停止并暂停后续' }))
  expect(api.pauseQueue).toHaveBeenCalledWith(expect.objectContaining({ onlyIfPending: true }))
  vi.mocked(api.submissions).mockResolvedValue([{ ...queued, state: 'accepted', runId: next.runId }])
  await act(async () => emit({ ...streamEvent(1, ''), taskId: queued.submissionId, runId: next.runId, type: 'run.state', data: { status: 'running' } }))
  await act(async () => pause.resolve())
  expect(api.stop).toHaveBeenCalledWith(first.runId)
  expect(screen.queryByRole('button', { name: '停止当前' })).toBeEnabled()
})

it('keeps a paused built-in queue identifiable without letting an ACP conversation run it', async () => {
  const { api, state } = executionFixture([conversation('a', '外接会话', '新要求')])
  api.acp = vi.fn(async () => ({ snapshot: nativeSnapshot(), conversation: structuredClone(state.get('a')!) }))
  vi.mocked(api.submissions).mockResolvedValue([{ ...queuedSubmission('pending'), queuePausedReason: 'user' }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  const card = await screen.findByRole('article', { name: '待处理消息' })
  expect(card).toHaveTextContent('果铃内置')
  expect(within(card).getByRole('button', { name: /立即执行/ })).toBeDisabled()
  expect(within(card).getByRole('button', { name: '继续排队任务' })).toBeDisabled()
})

it('retains a numbered image on an ACP switch and sends it only after returning to the built-in assistant', async () => {
  const record = conversation('a', '切换助手', '参考①调整')
  record.inputAttachments = [{ attachmentId: 'picture', representationId: 'rep', delivery: 'inline',
    region: { id: 'capture', number: 1, mode: 'rectangle', capturedAt: 1, candidates: [],
      viewport: { width: 800, height: 450 }, crop: { x: 20, y: 15, width: 30, height: 60 } } }]
  const { api, state } = executionFixture([record])
  const builtin = { ...nativeSnapshot(), selectedAgentId: 'builtin' as const, phase: 'idle' as const }
  let publish!: Parameters<NonNullable<ExecutionDesktopAPI['subscribeAcp']>>[0]
  api.subscribeAcp = listener => { publish = listener; return () => {} }
  api.acp = vi.fn(async () => ({ snapshot: builtin, conversation: structuredClone(state.get('a')!) }))
  vi.stubGlobal('desktopAPI', { attachments: {} })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: '固定引用 ①' })
  const identity = { workspaceId: 'workspace', conversationId: 'a' }
  await act(async () => publish({ ...identity, snapshot: nativeSnapshot() }))
  const warning = await screen.findByText('当前助手不能接收截图。请切换助手，或移除截图后发送。')
  fireEvent.click(within(warning.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: '关闭提示' }))
  expect(warning).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(api.send).not.toHaveBeenCalled()
  expect(state.get('a')!.inputAttachments).toEqual(record.inputAttachments)
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('参考①调整')
  await act(async () => publish({ ...identity, snapshot: builtin }))
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0]![0].attachments).toEqual(record.inputAttachments)
})

it('reveals the existing resume action when an Agent switch paused waiting work without run events', async () => {
  const { api, state } = executionFixture([conversation('a', '切回内置', '新要求')])
  const builtin = { ...nativeSnapshot(), selectedAgentId: 'builtin' as const, phase: 'idle' as const }
  let publish!: Parameters<NonNullable<ExecutionDesktopAPI['subscribeAcp']>>[0]
  api.subscribeAcp = listener => { publish = listener; return () => {} }
  api.acp = vi.fn(async () => ({ snapshot: builtin, conversation: structuredClone(state.get('a')!) }))
  const queued = queuedSubmission('pending')
  vi.mocked(api.submissions).mockResolvedValue([queued])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('button', { name: /立即执行/ })).toBeEnabled())
  const identity = { workspaceId: 'workspace', conversationId: 'a' }
  await act(async () => publish({ ...identity, snapshot: nativeSnapshot() }))
  vi.mocked(api.submissions).mockResolvedValue([{ ...queued, queuePausedReason: 'user' }])
  await act(async () => publish({ ...identity, snapshot: builtin }))
  expect(screen.getByRole('button', { name: '继续排队任务' })).toBeEnabled()
  expect(api.resumeQueue).not.toHaveBeenCalled()
})

it('offers an explicit resume for a user-paused queue through the existing resume operation', async () => {
  const { api } = executionFixture([conversation('a', '暂停队列会话')])
  vi.mocked(api.submissions).mockResolvedValue([{ ...queuedSubmission('11111111-1111-4111-8111-111111111111'), queuePausedReason: 'user' }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  expect(await screen.findByText(/后续任务已暂停，消息和草稿仍保留。/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '继续排队任务' }))
  await waitFor(() => expect(api.resumeQueue).toHaveBeenCalledWith({ workspaceId: 'workspace', conversationId: 'a' }))
  expect(screen.getByRole('button', { name: '立即执行（先停止当前任务）' })).toBeVisible()
})

it('keeps sessions parallel in the workspace and preserves historical homes without using them as filters', async () => {
  const a = { ...conversation('a', '甲', '继续写'), home: { kind: 'file' as const, path: 'Unit/a.md', workspaceId: 'workspace' } }
  const b = { ...conversation('b', '乙'), home: { kind: 'folder' as const, path: 'Unit/Sub', workspaceId: 'workspace' } }
  const { api, state } = executionFixture([a, b, conversation('d', '根会话')])
  render(<WorkbenchSessionPortalProvider><TestResources /><ExecutionAssistant root="C:/workspace" api={api}
    settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} /></WorkbenchSessionPortalProvider>)
  await waitFor(() => expect(screen.getByRole('button', { name: '甲' })).toHaveAttribute('aria-current', 'page'))
  fireEvent.click(await screen.findByRole('button', { name: 'Unit' }))
  expect(screen.getByRole('button', { name: '乙' })).toBeVisible()
  expect(screen.getByRole('button', { name: '根会话' })).toBeVisible()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('继续写')
  expect(state.get('a')!.home).toEqual(a.home)
  fireEvent.click(screen.getByRole('button', { name: '新建会话' }))
  await waitFor(() => expect(api.createConversation).toHaveBeenCalledWith('workspace'))
  expect(api.setConversationHome).not.toHaveBeenCalled()
})

it('opens ChatGPT OAuth setup directly from the assistant model menu without changing the saved model', async () => {
  const { api } = executionFixture([conversation('a', '会话 A')])
  const settingsAPI = settingsFixture(true)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveAttribute('title', expect.stringContaining('fixture-provider · fixture-model')))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  fireEvent.click(within(screen.getByRole('group', { name: '对话模型选择' })).getByRole('button', { name: '登录 ChatGPT（OAuth）…' }))
  await screen.findByRole('dialog', { name: '模型与连接' })
  await waitFor(() => expect(screen.getByRole('button', { name: '使用 ChatGPT 登录' })).toBeEnabled())
  expect(screen.queryByLabelText('API 地址')).toBeNull()
  expect(screen.queryByRole('button', { name: '保存连接' })).toBeNull()
  expect(settingsAPI.saveProfile).not.toHaveBeenCalled()
  expect(settingsAPI.startOAuthLogin).not.toHaveBeenCalled()
})

it('folds same-state increments into one card and lets a final snapshot replace provisional content without exposing internal ids', async () => {
  const base = { conversationId: 'conversation', taskId: 'task', runId: 'run', time: 1, source: 'builtin' as const }
  const events: ExecutionEvent[] = [
    { ...base, eventId: 'e1', itemId: 'answer', sequence: 1, type: 'text', update: 'append', data: { text: '正' } },
    { ...base, eventId: 'e2', itemId: 'answer', sequence: 2, type: 'text', update: 'append', data: { text: '在生成' } },
    { ...base, eventId: 'e3', itemId: 'answer', sequence: 3, type: 'text', update: 'snapshot', data: { text: '最终回答', status: 'completed' } },
    { ...base, eventId: 'e4', itemId: 'tool', sequence: 4, type: 'tool', update: 'append', data: { label: '修改正文', status: 'executing', toolName: 'document.replace', operationId: 'operation-secret', documentId: 'document-secret' } },
    { ...base, eventId: 'e5', itemId: 'tool', sequence: 5, type: 'tool', update: 'snapshot', data: { label: '正文已更新', status: 'returned', toolName: 'document.replace', operationId: 'operation-secret', documentId: 'document-secret' } },
  ]
  const projection = foldExecutionEvents(emptyExecutionProjection('conversation'), events)
  render(<ExecutionTimeline projection={projection} />)
  expect(screen.getByRole('article', { name: '回复' })).toHaveTextContent('最终回答')
  expect(screen.queryByText('正在生成')).toBeNull()
  // Settled tools are grouped and collapsed until the user opens their history.
  const group = screen.getByRole('article', { name: '工具组' })
  fireEvent.click(within(group).getByText('1 次工具调用'))
  const tool = await within(group).findByRole('article', { name: '工具执行' })
  expect(within(group).getAllByRole('article', { name: '工具执行' })).toHaveLength(1)
  expect(tool).toHaveTextContent('正文已更新 · 已返回')
  expect(tool).not.toHaveTextContent('operation-secret')
  expect(tool).not.toHaveTextContent('document-secret')
})

it('M07-T07/S10-T05 freezes the exact send without a service notice, pins the shown route and sends the chosen permission level', async () => {
  const { api } = executionFixture([conversation('a', '会话 A'), conversation('b', '会话 B')])
  const captureDocuments = vi.fn(async () => [{ documentId: 'document-a', epoch: 'epoch', revision: 3, writable: [{ kind: 'document' as const }] }])
  const prepareSend = vi.fn(async () => true)
  const settingsAPI = settingsFixture(true)
  const { container } = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI} captureDocuments={captureDocuments} prepareSend={prepareSend} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '会话 A' })).toHaveAttribute('aria-current', 'page'))
  // The old write checkbox, scope details and inline attachment buttons are gone.
  expect(screen.queryByRole('checkbox', { name: '允许修改已绑定文档' })).toBeNull()
  expect(screen.queryByText('选择范围')).toBeNull()
  expect(screen.getByRole('button', { name: '权限：完全访问' })).toBeInTheDocument()
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(composer, { target: { value: '保留这份草稿' } })
  await waitFor(() => expect(captureDocuments).toHaveBeenCalledWith(true, false))
  fireEvent.click(screen.getByRole('button', { name: '会话 B' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '会话 B' })).toHaveAttribute('aria-current', 'page'))
  expect(api.draft).toHaveBeenCalledWith({ workspaceId: 'workspace', conversationId: 'a', expectedRevision: 1,
    draftTarget: { held: 'draft', files: [] },
    text: '保留这份草稿', documents: [{ documentId: 'document-a', epoch: 'epoch', revision: 3, writable: [{ kind: 'document' }], referenceId: 'document-a:file', pinned: false, displayLabel: '文档' }], attachments: [] })
  fireEvent.click(screen.getByRole('button', { name: '会话 A' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('保留这份草稿'))
  expect(captureDocuments).toHaveBeenCalledWith(true, false)
  expect(screen.getByLabelText('当前模型')).toHaveAttribute('title', expect.stringContaining('fixture-provider · fixture-model'))
  const references = screen.getByLabelText('本条消息的引用')
  expect(references).toHaveTextContent('已绑定文档')
  expect(references).not.toHaveTextContent('document-a')
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '直接发送' } })
  fireEvent.blur(screen.getByRole('textbox', { name: '给果铃AI发消息' }))
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(vi.mocked(api.send).mock.calls[0]![0]).toMatchObject({ workspaceId: 'workspace', conversationId: 'a', text: '直接发送', permission: 'full',
    documents: [{ documentId: 'document-a', writable: [{ kind: 'document' }] }],
    disclosedSettings: { profileRevision: 1, roles: { conversation: { provider: 'fixture-provider', model: 'fixture-model', billingKind: 'token-plan' } } } })
  // Read-only strips writes at send; a later level change never touches a task already sent.
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '权限：完全访问' }))
  const levels = screen.getByRole('menu', { name: '权限模式' })
  expect(within(levels).getAllByRole('menuitemradio').map(item => item.firstElementChild?.textContent)).toEqual(['完全访问', '完全访问（工作空间）', '修改前询问', '只读'])
  fireEvent.click(within(levels).getByRole('menuitemradio', { name: /^只读/ }))
  expect(screen.getByRole('button', { name: '权限：只读' })).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '只读发送' } })
  fireEvent.keyDown(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { key: 'Enter' })
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.send).mock.calls[1]![0]).toMatchObject({ permission: 'read-only', documents: [{ documentId: 'document-a', writable: [] }] })
  expect(localStorage.getItem('guoling.execution.permission.v1:workspace')).toBe('read-only')
  // A changed route in settings is simply what the next send pins; there is no notice to acknowledge.
  const changedSettings = settingsView(true)
  changedSettings.connections[0]!.connection.revision = 2
  vi.mocked(settingsAPI.read).mockResolvedValue(changedSettings)
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBeEnabled())
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '新路由' } })
  fireEvent.keyDown(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { key: 'Enter' })
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(3))
  expect(vi.mocked(api.send).mock.calls[2]![0]).toMatchObject({ disclosedSettings: { roles: { conversation: { connectionRevision: 2 } } } })
  expect(container.querySelector('.execution-assistant__toolbar')).toContainElement(screen.getByRole('button', { name: '切换模型' }))
  expect(container.querySelector('.execution-assistant__toolbar')).toContainElement(screen.getByRole('button', { name: '切换思考强度' }))
})

it('shows an actionable configuration error and does not prepare or send an unconfigured request', async () => {
  const { api } = executionFixture([conversation('a', '新会话')])
  const prepareSend = vi.fn(async () => true)
  render(<ExecutionAssistant root={null} api={api} settingsAPI={settingsFixture(false)} captureDocuments={vi.fn(async () => [])} prepareSend={prepareSend} />)
  await screen.findByText('未配置对话模型')
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '保持用户原话' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('尚未配置可用的对话模型')
  expect(alert).toHaveTextContent('消息未发送，草稿已保留')
  fireEvent.click(screen.getByRole('button', { name: '打开模型设置' }))
  expect(await screen.findByRole('dialog', { name: '模型与连接' })).toBeVisible()
  fireEvent.click(await screen.findByRole('button', { name: '关闭模型连接设置' }))
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('保持用户原话')
  expect(prepareSend).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
  expect(screen.getAllByRole('button', { name: /切换模型|切换/ }).length).toBeGreaterThan(0)
})

it('M12 keeps a newer teacher draft when blur persistence overlaps an explicit connection retry', async () => {
  const restored = { ...conversation('a', '恢复会话', '原任务'),
    runIndex: { builtinRunIds: ['run'], externalRunIds: [], externalPortIds: [] } }
  const { api, state } = executionFixture([restored])
  const failed: ExecutionRunRecord = { ...run('a'), status: 'failed',
    requests: [{ requestId: 'request', state: 'failed', failure: {
      outcome: 'rejected', kind: 'auth', code: 'http-401', message: 'HTTP 401', httpStatus: 401 } }] }
  const source = { submissionId: 'submission', workspaceId: 'workspace', conversationId: 'a', state: 'accepted' as const,
    mode: 'queue' as const, text: '原任务', documents: [], attachments: [], runId: 'run',
    model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'teacher-account', billing: 'token-plan' },
    createdAt: 1, updatedAt: 1 }
  vi.mocked(api.run).mockResolvedValue(failed)
  vi.mocked(api.submissions).mockResolvedValue([source])
  let releaseDraft!: () => void
  const draftGate = new Promise<void>(resolve => { releaseDraft = resolve })
  vi.mocked(api.draft).mockImplementation(async input => {
    await draftGate
    const current = state.get(input.conversationId)!
    const saved = { ...current, inputDraft: input.text, inputAttachments: input.attachments ?? [], revision: current.revision + 1 }
    state.set(saved.conversationId, saved)
    return structuredClone(saved)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const retry = await screen.findByRole('button', { name: '连接恢复后继续此任务' })
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(composer, { target: { value: '教师刚写的新草稿' } })
  fireEvent.blur(composer)
  await waitFor(() => expect(api.draft).toHaveBeenCalled())
  fireEvent.click(retry)
  expect(api.send).not.toHaveBeenCalled()
  releaseDraft()
  await screen.findByText(/输入框已有新的文字、附件或文档引用；新草稿已保留/)
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('教师刚写的新草稿')
  expect(state.get('a')?.inputDraft).toBe('教师刚写的新草稿')
  expect(api.send).not.toHaveBeenCalled()
})

function selectionContinuationFixture(fault: 'auth' | 'transport' | 'protocol' = 'auth', code: string = fault) {
  // Main stores frozen refs as `refs()` does and returns submissions in schema key
  // order (writable before selection); the restored composer view orders them differently.
  const range = { kind: 'markdown-range' as const, from: 2, to: 6 }
  const restored: ConversationRecord = { ...conversation('a', '恢复会话', '原任务'),
    runIndex: { builtinRunIds: ['run'], externalRunIds: [], externalPortIds: [] },
    frozenContextRefs: [{ contextRefId: 'doc', documentId: 'doc', epoch: 'epoch', revision: 3, writeScope: [range], selection: [range] }] }
  const { api, state } = executionFixture([restored])
  vi.mocked(api.draft).mockImplementation(async input => {
    const current = state.get(input.conversationId)!
    if (current.revision !== input.expectedRevision) throw new Error('stale')
    const saved: ConversationRecord = { ...current, inputDraft: input.text, inputAttachments: input.attachments ?? [], revision: current.revision + 1,
      frozenContextRefs: input.documents.map(value => ({ contextRefId: value.documentId, documentId: value.documentId, epoch: value.epoch,
        revision: value.revision, writeScope: value.writable, ...(value.selection?.length ? { selection: value.selection } : {}) })) }
    state.set(saved.conversationId, saved); return structuredClone(saved)
  })
  vi.mocked(api.run).mockResolvedValue({ ...run('a'), status: 'failed', requests: [{ requestId: 'request', state: 'failed', failure: fault === 'auth'
      ? { outcome: 'rejected', kind: 'auth', code: 'http-401', message: 'HTTP 401', httpStatus: 401 }
      : { outcome: 'unknown', kind: fault, code, message: '结果未知' } }] })
  const documents = [{ documentId: 'doc', epoch: 'epoch', revision: 3, writable: [range], selection: [range] }]
  vi.mocked(api.submissions).mockResolvedValue([{ submissionId: 'submission', workspaceId: 'workspace', conversationId: 'a', state: 'accepted' as const,
    mode: 'queue' as const, text: '原任务', documents, attachments: [], runId: 'run',
    model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'teacher-account', billing: 'token-plan' }, createdAt: 1, updatedAt: 1 }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  return { api, state, documents }
}

it('M12 continues a failed selection task whose restored references differ from the submission only by key order', async () => {
  const { api, documents } = selectionContinuationFixture()
  fireEvent.click(await screen.findByRole('button', { name: '连接恢复后继续此任务' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: '原任务', documents, attachments: [], retryOfRunId: 'run' })
  expect(screen.queryByText(/输入框已有新的文字、附件或文档引用/)).toBeNull()
})

it('M12 lets the teacher clear the restored draft and still continue the frozen task, matching Main', async () => {
  const { api, state, documents } = selectionContinuationFixture()
  const retry = await screen.findByRole('button', { name: '连接恢复后继续此任务' })
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(composer, { target: { value: '' } })
  fireEvent.blur(composer)
  await waitFor(() => expect(state.get('a')?.inputDraft).toBe(''))
  fireEvent.click(retry)
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: '原任务', documents, retryOfRunId: 'run' })
})

it('opens model selection without resending when the requested model is unavailable', async () => {
  const { api } = selectionContinuationFixture('protocol', 'model_not_found')
  const change = await screen.findByRole('button', { name: '更换模型' })
  expect(screen.getByRole('alert')).toHaveTextContent(/模型不存在.*无权使用/)
  fireEvent.click(change)
  expect(await screen.findByRole('group', { name: '对话模型选择' })).toBeVisible()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('原任务')
  expect(api.send).not.toHaveBeenCalled()
})

it('keeps generic 404 recovery separate from a missing model', async () => {
  selectionContinuationFixture('protocol', 'http-404')
  await screen.findByRole('button', { name: '连接恢复后继续此任务' })
  expect(screen.getByRole('alert')).toHaveTextContent('检查连接配置')
  expect(screen.queryByRole('button', { name: '更换模型' })).toBeNull()
})

it('continues the frozen task once after an authentication failure', async () => {
  const { api, documents } = selectionContinuationFixture('auth')
  const retry = await screen.findByRole('button', { name: '连接恢复后继续此任务' })
  expect(screen.getByRole('alert')).toHaveTextContent('模型连接认证失败')
  fireEvent.click(retry); fireEvent.click(retry)
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: '原任务', documents, retryOfRunId: 'run' })
})

function reopenedTask(reason: 'auth' | 'question' | 'request') {
  const restored = conversation('a', '重开会话')
  restored.runIndex.builtinRunIds = ['run']
  const { api } = executionFixture([restored])
  const fileContext = { openFiles: [], references: [
    { path: 'C:/workspace/报名.xlsx', scope: 'range' as const, focus: { sheet: '原表', range: 'B2' }, pinned: true, fileVersion: 'v1' },
    { path: 'C:/workspace/说明.pptx', scope: 'object' as const, focus: { page: 0, shapeIds: ['3'] }, pinned: true, fileVersion: 'v2' },
  ] }
  const original = run('a')
  original.input.permission = 'ask'
  original.input.instruction = '原任务'
  if (reason === 'auth') {
    original.input.fileContext = fileContext
    original.status = 'failed'
    original.requests = [{ requestId: 'request', state: 'failed', failure: {
      outcome: 'rejected', kind: 'auth', code: 'http-401', message: 'HTTP 401', httpStatus: 401 } }]
  } else if (reason === 'request') {
    original.status = 'interrupted'
    original.failure = { code: 'application-interrupted', outcome: 'unknown', message: '上次运行已中断' }
    original.requests = [{ requestId: 'first', state: 'completed' }, { requestId: 'second', state: 'failed', failure: {
      kind: 'transport', code: 'interrupted-request', outcome: 'unknown', message: '应用中断前的模型结果未知，未自动重发' } }]
  } else {
    original.status = 'interrupted'
    original.failure = { code: 'application-interrupted', message: '上次运行已中断' }
    original.requests = [{ requestId: 'request', state: 'completed' }]
    original.tools = [{ callId: 'request:0', providerCallId: 'question', requestId: 'request',
      call: { name: 'ask_user', input: {} }, state: 'returned', result: { kind: 'error', code: 'question-unanswered', message: '应用中断时问题尚未回答' } }]
  }
  vi.mocked(api.run).mockResolvedValue(original)
  vi.mocked(api.submissions).mockResolvedValue([{ submissionId: original.input.taskId, workspaceId: 'workspace', conversationId: 'a',
    state: 'accepted', mode: 'queue', text: original.input.instruction, documents: [], attachments: [], runId: 'run',
    fileContext: original.input.fileContext, permission: original.input.permission,
    model: { provider: 'fixture', model: 'fixture', accountId: 'fixture', billing: 'unknown' }, createdAt: 1, updatedAt: 1 }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  return { api, fileContext }
}

it('continues a reopened task with its frozen Office pins without attaching them to the next message', async () => {
  const { api, fileContext } = reopenedTask('auth')
  const retry = await screen.findByRole('button', { name: '连接恢复后继续此任务' })
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  expect(composer).toHaveValue('')
  fireEvent.click(retry)
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ conversationId: 'a', text: '原任务', fileContext, permission: 'ask', retryOfRunId: 'run' })
  fireEvent.change(composer, { target: { value: '新任务' } })
  fireEvent.click(screen.getByRole('button', { name: '加入队列' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  const next = vi.mocked(api.send).mock.calls[1][0]
  expect(next).toMatchObject({ text: '新任务', permission: 'full', fileContext: { references: [] } })
  expect(next.retryOfRunId).toBeUndefined()
})

it('keeps a new Excel pin when continuing a reopened task would use another selection', async () => {
  const path = 'C:/workspace/报名.xlsx'
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], path)
  officeFocus.updateLocation(path, { sheet: '原表', range: 'C3' })
  try {
    const { api } = reopenedTask('auth')
    fireEvent.click(await screen.findByRole('button', { name: '固定 报名.xlsx' }))
    fireEvent.click(await screen.findByRole('button', { name: '连接恢复后继续此任务' }))
    await screen.findByText(/输入框已有新的文字、附件或文档引用/)
    expect(screen.getByRole('button', { name: '取消固定 报名.xlsx' })).toBeEnabled()
    expect(api.send).not.toHaveBeenCalled()
  } finally { officeFocus.setOpenFiles([], null) }
})

it('offers a single explicit continuation of a reopened task interrupted while awaiting an answer', async () => {
  const { api } = reopenedTask('question')
  const retry = await screen.findByRole('button', { name: '继续中断的任务' })
  expect(screen.getByRole('alert')).toHaveTextContent('修改前询问')
  expect(api.send).not.toHaveBeenCalled()
  fireEvent.click(retry); fireEvent.click(retry)
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ conversationId: 'a', text: '原任务', permission: 'ask', retryOfRunId: 'run' })
})

it('distinguishes a request interrupted by app exit from an exhausted network retry', async () => {
  const { api } = reopenedTask('request')
  const retry = await screen.findByRole('button', { name: '继续中断的任务' })
  const notice = screen.getByRole('alert')
  expect(notice).toHaveTextContent(/请求.*结果未知.*未自动重发/)
  expect(notice).not.toHaveTextContent(/检查网络|重试未能恢复/)
  expect(api.send).not.toHaveBeenCalled()
  fireEvent.click(retry)
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: '原任务', retryOfRunId: 'run' })
})

it('explains a transport interruption and offers a manual continuation', async () => {
  const { api } = selectionContinuationFixture('transport')
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent(/模型连接中断.*结果未知.*未自动重发/)
  expect(alert).not.toHaveTextContent('重试未能恢复')
  expect(api.send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '连接恢复后继续此任务' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
})

it('keeps a newer draft when a connection fails', async () => {
  const { api } = selectionContinuationFixture('auth')
  const retry = await screen.findByRole('button', { name: '连接恢复后继续此任务' })
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '新的草稿' } })
  fireEvent.click(retry)
  await screen.findByText(/输入框已有新的文字、附件或文档引用；新草稿已保留/)
  expect(api.send).not.toHaveBeenCalled()
})

it('explains a filtered response and distinguishes reported usage from billing', async () => {
  const restored = conversation('a', '恢复会话')
  restored.runIndex.builtinRunIds = ['run']
  const { api } = executionFixture([restored])
  vi.mocked(api.run).mockResolvedValue({ ...run('a'), status: 'failed', requests: [{
    requestId: 'request', state: 'failed', usage: { totalTokens: 42, raw: {} },
    failure: { outcome: 'unknown', kind: 'server', code: 'responses-provider-response-incomplete',
      providerCode: 'content_filter', httpStatus: 200, message: '响应未完成' },
  }] })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent(/内容过滤.*已报告用量.*计费/)
  expect(alert).not.toHaveTextContent(/HTTP 200|content_filter|用量未知|连接恢复/)
  expect(api.send).not.toHaveBeenCalled()
})

it.each(['response-incomplete', 'incomplete-stream', 'chatgpt-stream-truncated', 'responses-stream-truncated'])('offers manual review after a truncated response (%s)', async protocol => {
  const { api, documents } = selectionContinuationFixture('protocol', protocol)
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('模型响应不完整')
  expect(alert).toHaveTextContent('结果和用量未知')
  expect(api.send).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '连接恢复后继续此任务' })).toBeNull()
  expect(screen.queryByText(/本次已达到.*模型请求上限/)).toBeNull()
  fireEvent.click(within(alert).getByRole('button', { name: '核对结果后继续此任务' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: '原任务', documents, retryOfRunId: 'run' })
})

it('keeps a protocol mismatch distinct from a truncated response and dismisses it without sending', async () => {
  const { api } = selectionContinuationFixture('protocol', 'chatgpt-protocol-mismatch')
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('请检查连接配置')
  fireEvent.click(within(alert).getByRole('button', { name: '关闭提示' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(api.send).not.toHaveBeenCalled()
})

it('gives IME and menus priority, keeps Shift+Enter multiline, and funnels Enter and the button through one submission path', async () => {
  const { api } = executionFixture([conversation('a', '输入测试')])
  render(<ExecutionAssistant root={null} api={api} settingsAPI={settingsFixture(true)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBeEnabled())
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(composer, { target: { value: '中文输入' } })
  fireEvent.compositionStart(composer)
  fireEvent.keyDown(composer, { key: 'Enter', isComposing: true })
  fireEvent.compositionEnd(composer)
  fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true })
  expect(api.send).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.keyDown(composer, { key: 'Enter' })
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect((api.send as ReturnType<typeof vi.fn>).mock.calls[0]![0].submissionId).toMatch(/^[0-9a-f-]{36}$/)
})

const conversationWithMessages = (id: string, title: string, prefix: string, count: number): ConversationRecord => ({
  ...conversation(id, title),
  messages: Array.from({ length: count }, (_, index) => ({
    messageId: `${id}-user-${index + 1}`,
    role: 'user' as const,
    text: `${prefix}-${String(index + 1).padStart(2, '0')}`,
    createdAt: index + 1,
    attachmentIds: [],
  })).flatMap((message, index) => index % 5 === 0
    ? [message, { messageId: `${id}-assistant-${index + 1}`, role: 'assistant' as const, text: `回复-${prefix}-${index + 1}`, createdAt: index + 1, attachmentIds: [] }]
    : [message]),
})

it('keeps a long user history bounded while every older message remains reachable without remounting the composer', async () => {
  const { api } = executionFixture([conversationWithMessages('a', '长会话', '消息', 45)])
  render(<ExecutionAssistant root={null} api={api} settingsAPI={settingsFixture(true)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)

  await screen.findByText('消息-45')
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  expect(screen.getAllByLabelText('用户消息')).toHaveLength(20)
  expect(screen.getByText('消息-26')).toBeInTheDocument()
  expect(screen.queryByText('消息-25')).toBeNull()
  expect(screen.getByText('第 3 / 3 组 · 共 45 条')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '查看更早的用户消息' }))
  expect(screen.getAllByLabelText('用户消息')).toHaveLength(20)
  expect(screen.getByText('消息-06')).toBeInTheDocument()
  expect(screen.getByText('消息-25')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBe(composer)

  fireEvent.click(screen.getByRole('button', { name: '查看更早的用户消息' }))
  expect(screen.getAllByLabelText('用户消息')).toHaveLength(5)
  expect(screen.getByText('消息-01')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '跳到最新用户消息' }))
  expect(screen.getByText('消息-45')).toBeInTheDocument()
  expect(screen.getAllByLabelText('用户消息')).toHaveLength(20)
  expect(api.subscribe).toHaveBeenCalledTimes(1)
})

it('remembers the independent user-history window when switching conversations without replacing the composer', async () => {
  const first = conversationWithMessages('a', '会话 A', '甲', 45)
  const second = conversationWithMessages('b', '会话 B', '乙', 45)
  const { api } = executionFixture([first, second])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)

  await screen.findByText('甲-45')
  fireEvent.click(screen.getByRole('button', { name: '查看更早的用户消息' }))
  expect(screen.getByText('甲-06')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '会话 B' }))
  await screen.findByText('乙-45')
  expect(screen.queryByText('乙-25')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '查看更早的用户消息' }))
  fireEvent.click(screen.getByRole('button', { name: '查看更早的用户消息' }))
  expect(screen.getByText('乙-01')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '会话 A' }))
  await screen.findByText('甲-06')
  expect(screen.getByText('甲-25')).toBeInTheDocument()
  expect(screen.queryByText('甲-26')).toBeNull()
  expect(screen.getByText('第 2 / 3 组 · 共 45 条')).toBeInTheDocument()
})

it('keeps the assistant focused on the current conversation and composer while low-frequency search stays in More', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const { container } = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveAttribute('title', expect.stringContaining('fixture-provider · fixture-model')))
  expect(container.querySelector('.execution-assistant__title')).toHaveTextContent('课堂讨论')
  expect(screen.queryByRole('textbox', { name: '会话名称' })).toBeNull()
  expect(screen.queryByRole('button', { name: '保存名称' })).toBeNull()
  expect(screen.queryByText('当前没有正在运行的任务')).toBeNull()
  expect(screen.queryByRole('textbox', { name: '历史关键词' })).toBeNull()
  expect(container.querySelector('.execution-assistant__composer')).not.toHaveTextContent('没有引用也可以直接对话')
  fireEvent.click(container.querySelector('.execution-assistant__more > summary')!)
  fireEvent.click(screen.getByRole('button', { name: '搜索历史' }))
  expect(screen.getByRole('textbox', { name: '历史关键词' })).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toBeInTheDocument()
})

it('switches a verified configured conversation model from the composer and confirms the saved route', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  const alternate = structuredClone(current.connections[0]!)
  alternate.connection.id = 'alternate'
  alternate.connection.provider = 'alternate-provider'
  alternate.connection.accountId = 'alternate-account'
  current.connections.push(alternate)
  current.capabilityRecords = [{ connectionId: 'alternate', connectionRevision: 1, model: 'alternate-model', parametersKey: '{"protocol":"openai-chat","parameters":{}}',
    facts: { tools: { status: 'supported', observedAt: 1, source: 'probe' } },
    lastProbe: { observedAt: 1, checks: ['tools'], requestCount: 1, outcomes: [] } }]
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveAttribute('title', expect.stringContaining('fixture-provider · fixture-model')))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  const choices = screen.getByRole('group', { name: '对话模型选择' })
  expect(choices).toHaveTextContent('alternate-account · Token Plan')
  fireEvent.click(within(choices).getByRole('button', { name: /alternate-modelalternate-provider/ }))
  await waitFor(() => expect(settingsAPI.saveProfile).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 1,
    roles: expect.objectContaining({ conversation: { connectionId: 'alternate', model: 'alternate-model', parameters: {} } }) })))
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveAttribute('title', expect.stringContaining('alternate-provider · alternate-model')))
  expect(screen.queryByRole('group', { name: '对话模型选择' })).toBeNull()
  expect(api.send).not.toHaveBeenCalled()
})

it('reports an empty directory and retries into a selectable model without losing the current choice', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const settingsAPI = settingsFixture(true)
  let current = settingsView(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async ({ roles }) => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles } }
    return structuredClone(current.profile)
  })
  vi.mocked(settingsAPI.discoverModels).mockResolvedValueOnce({ connectionId: 'connection', connectionRevision: 1,
    models: [], capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
    .mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
      models: [{ id: 'retry-model', displayName: '重试模型' }], capabilitiesVerified: false,
      source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  expect(settingsAPI.discoverModels).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  const menu = screen.getByRole('group', { name: '对话模型选择' })
  const retry = await within(menu).findByRole('button', { name: '重试目录' })
  expect(within(menu).getByText(/服务返回了空模型目录/)).toBeVisible()
  expect(settingsAPI.discoverModels).toHaveBeenCalledOnce()
  expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model')
  expect(settingsAPI.saveProfile).not.toHaveBeenCalled()
  fireEvent.click(retry)
  const model = await within(menu).findByRole('button', { name: /重试模型/ })
  fireEvent.click(model)
  await waitFor(() => expect(settingsAPI.saveProfile).toHaveBeenCalledWith(expect.objectContaining({
    roles: expect.objectContaining({ conversation: expect.objectContaining({ model: 'retry-model' }) }),
  })))
  expect(settingsAPI.discoverModels).toHaveBeenCalledTimes(2)
  expect(settingsAPI.discoverModels).toHaveBeenNthCalledWith(1, 'connection', 1, 'auto')
  expect(settingsAPI.discoverModels).toHaveBeenNthCalledWith(2, 'connection', 1)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveAttribute('title', expect.stringContaining('fixture-provider · retry-model')))
  expect(screen.queryByRole('group', { name: '对话模型选择' })).toBeNull()
  expect(api.send).not.toHaveBeenCalled()
})

it('checks an OAuth connection used by managed image roles at startup while the API conversation stays selected', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const settingsAPI = settingsFixture(true), settings = settingsView(true)
  const selected = settings.connections[0]!.connection
  settings.connections.push({ hasCredential: true, revoked: false, connection: { ...selected, id: 'images',
    provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
    auth: { kind: 'oauth', credentialRef: 'fixture-oauth' } } })
  const managed = { connectionId: 'images', model: 'gpt-image-2', followOAuthDefault: true as const }
  settings.profile.roles.imageGenerate = managed
  settings.profile.roles.imageEdit = managed
  vi.mocked(settingsAPI.read).mockResolvedValue(settings)
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'images', connectionRevision: 1,
    models: [{ id: 'gpt-image-2' }], capabilitiesVerified: false, source: 'cache', checkedAt: '2026-09-25T00:00:00.000Z' })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(settingsAPI.discoverModels).toHaveBeenCalledWith('images', 1, 'auto'))
  expect(settingsAPI.discoverModels).toHaveBeenCalledOnce()
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(settingsAPI.discoverModels).toHaveBeenNthCalledWith(2, 'images', 1, 'auto')
  expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model')
  expect(settingsAPI.saveProfile).not.toHaveBeenCalled()
})

it('keeps model and thinking-strength menus separate without mutating the configured route', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const current = settingsView(true)
  current.profile.roles.conversation!.parameters = { reasoning_effort: 'low', temperature: 0.4, max_tokens: 24000 }
  const selected = structuredClone(current.profile.roles)
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockResolvedValue(current)
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: [{ id: 'fixture-model', reasoningEfforts: [{ effort: 'low' }, { effort: 'high' }] }],
    capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  const { container } = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  const modelButton = screen.getByRole('button', { name: '切换模型' })
  const effortButton = screen.getByRole('button', { name: '切换思考强度' })
  expect(container.querySelector('.execution-assistant__toolbar')).toContainElement(modelButton)
  expect(container.querySelector('.execution-assistant__toolbar')).toContainElement(effortButton)

  fireEvent.click(modelButton)
  const models = screen.getByRole('group', { name: '对话模型选择' })
  await within(models).findByRole('button', { name: /fixture-modelfixture-provider/ })
  expect(within(models).getByRole('group', { name: '全部连接与模型' })).toBeVisible()
  expect(within(models).queryByRole('group', { name: '推理强度' })).toBeNull()
  expect(screen.queryByRole('group', { name: '思考强度选择' })).toBeNull()
  expect(modelButton).toHaveAttribute('aria-expanded', 'true')
  expect(effortButton).toHaveAttribute('aria-expanded', 'false')

  fireEvent.click(effortButton)
  const efforts = screen.getByRole('group', { name: '思考强度选择' })
  expect(screen.queryByRole('group', { name: '对话模型选择' })).toBeNull()
  expect(within(efforts).getByRole('group', { name: '推理强度' })).toBeVisible()
  expect(within(efforts).queryByRole('group', { name: '全部连接与模型' })).toBeNull()
  expect(within(efforts).queryByRole('textbox', { name: '搜索模型' })).toBeNull()
  expect(within(efforts).queryByRole('button', { name: /fixture-modelfixture-provider/ })).toBeNull()
  expect(modelButton).toHaveAttribute('aria-expanded', 'false')
  expect(effortButton).toHaveAttribute('aria-expanded', 'true')

  fireEvent.click(modelButton)
  expect(screen.getByRole('group', { name: '对话模型选择' })).toBeVisible()
  expect(screen.queryByRole('group', { name: '思考强度选择' })).toBeNull()
  expect(current.profile.roles).toEqual(selected)
  expect(settingsAPI.saveProfile).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it('offers a discovered model and provider-declared reasoning strengths without typing a model ID or sending a request', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: [{ id: 'catalog-model', displayName: '目录模型', reasoningEfforts: [{ effort: 'low' }, { effort: 'high' }], defaultReasoningEffort: 'low' }],
    capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  const menu = screen.getByRole('group', { name: '对话模型选择' })
  const discovered = await within(menu).findByRole('button', { name: /目录模型/ })
  expect(discovered).toHaveTextContent('目录能力未验证')
  fireEvent.click(discovered)
  await waitFor(() => expect(current.profile.roles.conversation).toEqual({ connectionId: 'connection', model: 'catalog-model', parameters: { reasoning_effort: 'low' } }))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  fireEvent.click(within(screen.getByRole('group', { name: '推理强度' })).getByRole('button', { name: '高' }))
  await waitFor(() => expect(current.profile.roles.conversation).toEqual({ connectionId: 'connection', model: 'catalog-model', parameters: { reasoning_effort: 'high' } }))
  expect(api.send).not.toHaveBeenCalled()
})

it('edits saved OAuth reasoning.effort without conflicting shorthand or losing reasoning summary', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.connections[0]!.connection.protocol = 'chatgpt-responses'
  current.connections[0]!.connection.auth.kind = 'oauth'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'oauth-model',
    parameters: { reasoning: { effort: 'medium', summary: 'auto' }, temperature: 0.4 } }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: [{ id: 'oauth-model', reasoningEfforts: [{ effort: 'medium' }, { effort: 'high' }] }],
    capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('oauth-model'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const strength = await within(screen.getByRole('group', { name: '推理强度' })).findByRole('button', { name: '中' })
  expect(strength).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(within(screen.getByRole('group', { name: '推理强度' })).getByRole('button', { name: '高' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ reasoning: { effort: 'high', summary: 'auto' }, temperature: 0.4 }))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  fireEvent.click(within(screen.getByRole('group', { name: '推理强度' })).getByRole('button', { name: '默认' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ reasoning: { summary: 'auto' }, temperature: 0.4 }))
  expect(api.send).not.toHaveBeenCalled()
})

it('offers documented GPT-6 OAuth strengths when the directory omits them without claiming account verification', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.connections[0]!.connection.provider = 'openai'
  current.connections[0]!.connection.protocol = 'chatgpt-responses'
  current.connections[0]!.connection.auth.kind = 'oauth'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'gpt-6-luna' }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: [{ id: 'gpt-6-luna' }], capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('gpt-6-luna'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const effort = within(screen.getByRole('group', { name: '思考强度选择' })).getByRole('group', { name: '推理强度' })
  await waitFor(() => expect(effort).toHaveTextContent('模型文档补充；当前连接目录未声明，实际支持尚未验证'))
  expect(effort).not.toHaveTextContent('工具调用在此模式下要求 Responses')
  for (const label of ['关闭', '低', '中', '高', '极高', '最高']) expect(within(effort).getByRole('button', { name: label })).toBeInTheDocument()
  expect(within(effort).queryByRole('button', { name: '极低' })).toBeNull()
  fireEvent.click(within(effort).getByRole('button', { name: '最高' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ reasoning: { effort: 'max' } }))
  expect(api.send).not.toHaveBeenCalled()
})

it('explains GPT Chat tool compatibility without blocking effort selection and removes the hint for thinking off', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.profile.roles.conversation = { connectionId: 'connection', model: 'gpt-6-luna', parameters: { reasoning_effort: 'high' } }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('gpt-6-luna'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const effort = screen.getByRole('group', { name: '推理强度' })
  expect(effort).toHaveTextContent('工具调用在此模式下要求 Responses')
  expect(within(effort).getByRole('button', { name: '最高' })).toBeEnabled()
  fireEvent.click(within(effort).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(screen.queryByRole('group', { name: '思考强度选择' })).toBeNull())
  expect(current.profile.roles.conversation?.parameters).toEqual({ reasoning_effort: 'none' })
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  expect(screen.getByRole('group', { name: '推理强度' })).not.toHaveTextContent('工具调用在此模式下要求 Responses')
  expect(api.send).not.toHaveBeenCalled()
})

it('uses explicit live OAuth effort declarations instead of documented fallbacks', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const current = settingsView(true)
  current.connections[0]!.connection.provider = 'openai'
  current.connections[0]!.connection.protocol = 'chatgpt-responses'
  current.connections[0]!.connection.auth.kind = 'oauth'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'gpt-6-astra' }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockResolvedValue(current)
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: [{ id: 'gpt-6-astra', reasoningEfforts: [{ effort: 'low' }, { effort: 'high' }] }],
    capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('gpt-6-astra'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const effort = within(screen.getByRole('group', { name: '思考强度选择' })).getByRole('group', { name: '推理强度' })
  await waitFor(() => expect(effort).not.toHaveTextContent('模型文档补充'))
  expect(within(effort).getByRole('button', { name: '高' })).toBeInTheDocument()
  expect(within(effort).queryByRole('button', { name: '最高' })).toBeNull()
  expect(within(effort).queryByRole('button', { name: '关闭' })).toBeNull()
  expect(effort).not.toHaveTextContent('模型文档补充')
})

it('treats an explicit empty OAuth effort directory as authoritative', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const current = settingsView(true)
  current.connections[0]!.connection.provider = 'openai'
  current.connections[0]!.connection.protocol = 'chatgpt-responses'
  current.connections[0]!.connection.auth.kind = 'oauth'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'gpt-6-luna' }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockResolvedValue(current)
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: [{ id: 'gpt-6-luna', reasoningEfforts: [] }], capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('gpt-6-luna'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const effort = within(screen.getByRole('group', { name: '思考强度选择' })).getByRole('group', { name: '推理强度' })
  await waitFor(() => expect(effort).toHaveTextContent('此连接目录未提供可选强度'))
  expect(within(effort).getAllByRole('button')).toHaveLength(1)
  expect(within(effort).getByRole('button', { name: '默认' })).toBeInTheDocument()
})

it('refreshes the current ChatGPT quota automatically, after a task, and on manual retry without losing the last reading', async () => {
  const { api, emit } = executionFixture([conversation('a', '额度测试')])
  const settingsAPI = settingsFixture(true), state = settingsView(true)
  const chat = state.connections[0]!
  chat.connection = { ...chat.connection, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
    auth: { kind: 'oauth', credentialRef: 'one' }, billing: { kind: 'subscription' } }
  vi.mocked(settingsAPI.read).mockResolvedValue(state)
  const query = settingsAPI.chatGPTUsage = vi.fn<NonNullable<ExecutionSettingsAPI['chatGPTUsage']>>()
    .mockResolvedValueOnce({ windows: [{ seconds: 18000, usedPercent: 21.5, resetsAt: 1813442400 }, { seconds: 604800, usedPercent: 100 }] })
    .mockRejectedValueOnce(new Error('network detail'))
    .mockResolvedValueOnce({ windows: [{ seconds: 18000, usedPercent: 38 }] })
    .mockResolvedValue({ windows: [{ seconds: 18000, usedPercent: 42 }] })
  const view = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  const summary = await screen.findByTitle('查看 ChatGPT 剩余额度和重置时间')
  await waitFor(() => expect(summary).toHaveTextContent(/5 小时.*78.5%.*每周.*0%/))
  expect(query).toHaveBeenCalledWith('connection', 1)
  fireEvent.click(summary)
  expect(await screen.findByText(/重置$/)).toBeVisible()
  await act(async () => emit(streamEvent(1, '', 'run')))
  expect(await screen.findByText(/刷新失败，显示上次查询结果/)).toBeVisible()
  expect(summary).toHaveTextContent(/上次剩余.*78.5%/)
  expect(screen.queryByText(/network detail/)).toBeNull()
  vi.useFakeTimers()
  try {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新额度' })) })
    expect(summary).toHaveTextContent('62%')
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '给果铃AI发消息' })
    input.focus()
    fireEvent.change(input, { target: { value: '保留这段未发送的文字' } })
    input.setSelectionRange(2, 4)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(summary).toHaveTextContent('58%')
    expect(input).toHaveFocus()
    expect(input).toHaveValue('保留这段未发送的文字')
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4])
    view.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(query).toHaveBeenCalledTimes(4)
    expect(api.send).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it.each(['quota', 'rate-limit'] as const)('switches the ChatGPT account after a %s failure without changing models, signing in or replaying the task', async kind => {
  const restored = conversation('a', '恢复会话')
  restored.runIndex.builtinRunIds = ['run']
  const { api } = executionFixture([restored])
  const settingsAPI = settingsFixture(true), state = settingsView(true)
  const chat = state.connections[0]!
  chat.connection = { ...chat.connection, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
    accountId: 'user-1', auth: { kind: 'oauth', credentialRef: 'one' }, billing: { kind: 'subscription' } }
  chat.accountEmail = 'one@example.com'
  const oldReading = deferred<{ windows: { seconds: number; usedPercent: number }[] }>()
  settingsAPI.chatGPTUsage = vi.fn(async id => id === 'second' ? { windows: [{ seconds: 604800, usedPercent: 12 }] } : oldReading.promise)
  state.connections.push({ ...chat, accountEmail: 'two@example.com', connection: { ...chat.connection, id: 'second', accountId: 'user-2',
    auth: { kind: 'oauth', credentialRef: 'two' } } })
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(state))
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    state.profile = { ...state.profile, revision: state.profile.revision + 1, roles: input.roles }
    return structuredClone(state.profile)
  })
  const failed = run('a')
  failed.status = 'failed'
  failed.input.selection.connection = chat.connection
  failed.requests = [{ requestId: 'request', state: 'failed', failure: {
    outcome: 'rejected', kind, code: 'http-429', message: 'HTTP 429', httpStatus: 429 } }]
  vi.mocked(api.run).mockResolvedValue(failed)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: '切换到 two@example.com' }))
  expect(await screen.findByText('后续任务使用 two@example.com，本次任务未重发。')).toBeVisible()
  await act(async () => oldReading.resolve({ windows: [{ seconds: 604800, usedPercent: 98 }] }))
  expect(screen.getByTitle('查看 ChatGPT 剩余额度和重置时间')).toHaveTextContent(/每周.*88%/)
  expect(state.profile.roles.conversation).toEqual({ connectionId: 'second', model: 'fixture-model' })
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  expect(within(screen.getByRole('group', { name: '对话模型选择' })).getByRole('button', { name: '切换到 one@example.com' })).toBeVisible()
  expect(settingsAPI.saveProfile).toHaveBeenCalledTimes(1)
  expect(settingsAPI.startOAuthLogin).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it('distinguishes the optional plan from the default ChatGPT connection on the same account', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const settingsAPI = settingsFixture(true), state = settingsView(true)
  const chat = state.connections[0]!
  chat.connection = { ...chat.connection, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
    auth: { ...chat.connection.auth, kind: 'oauth' }, billing: { kind: 'subscription' } }
  state.connections.push({ ...chat, connection: { ...chat.connection, id: 'plan', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1' } })
  vi.mocked(settingsAPI.read).mockResolvedValue(state)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  const menu = screen.getByRole('group', { name: '全部连接与模型' })
  expect(within(menu).getByRole('group', { name: /连接 openai · ChatGPT 账号/ })).toBeVisible()
  expect(within(menu).getByRole('group', { name: /连接 openai · ChatGPT 套餐直连/ })).toBeVisible()
  expect(settingsAPI.startOAuthLogin).not.toHaveBeenCalled()
})

it('distinguishes same-model routes for the running task, queued message and next send using their own accounts', async () => {
  const current = conversation('a', '同一个型号')
  current.runIndex.builtinRunIds.push('run')
  const { api } = executionFixture([current])
  const live = run('a')
  const runningId = '123e4567-e89b-12d3-a456-426614173762'
  const queuedId = '123e4567-e89b-12d3-a456-426614174419'
  live.input.selection.model = 'fixture-model'
  Object.assign(live.input.selection.connection, { provider: 'fixture-provider', accountId: runningId,
    auth: { kind: 'oauth', credentialRef: 'private' }, billing: { kind: 'subscription' } })
  vi.mocked(api.run).mockResolvedValue(live)
  vi.mocked(api.submissions).mockResolvedValue([{ submissionId: 'q', workspaceId: 'workspace', conversationId: 'a',
    state: 'queued', mode: 'queue', text: '待处理', documents: [], attachments: [], createdAt: 2, updatedAt: 2,
    model: { provider: 'fixture-provider', model: 'fixture-model', accountId: queuedId, billing: 'metered' } }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  const route = await screen.findByText(/当前任务：/)
  const queued = await screen.findByRole('article', { name: '待处理消息' })
  expect(route).toHaveTextContent('当前任务：尾号 3762 · 订阅 · fixture-model')
  expect(queued).toHaveTextContent('fixture-provider · 尾号 4419 · 按量付费 · fixture-model')
  expect(screen.getByLabelText('当前模型')).toHaveTextContent('teacher-account · Token Plan · fixture-model')
  expect(document.body.innerHTML).not.toContain(runningId)
  expect(document.body.innerHTML).not.toContain(queuedId)
})

it('distinguishes same-model routes across providers without repeating the queued provider', async () => {
  const current = conversation('a', '不同供应商')
  current.runIndex.builtinRunIds.push('run')
  const { api } = executionFixture([current])
  const live = run('a')
  live.input.selection.model = 'fixture-model'
  live.input.selection.connection.provider = 'studio'
  vi.mocked(api.run).mockResolvedValue(live)
  vi.mocked(api.submissions).mockResolvedValue([{ submissionId: 'q', workspaceId: 'workspace', conversationId: 'a',
    state: 'queued', mode: 'queue', text: '待处理', documents: [], attachments: [], createdAt: 2, updatedAt: 2,
    model: { provider: 'workshop', model: 'fixture-model', accountId: 'unused-label', billing: 'metered' } }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  expect(await screen.findByText(/当前任务：/)).toHaveTextContent('当前任务：studio · fixture-model')
  const queued = await screen.findByRole('article', { name: '待处理消息' })
  expect(within(queued).getByText('workshop · fixture-model')).toBeVisible()
  expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-provider · fixture-model')
})

it('distinguishes same-model routes by billing alone and leaves unrelated model names compact', async () => {
  const { api } = executionFixture([conversation('a', '同一账号')])
  const settings = settingsView(true)
  const other = structuredClone(settings.connections[0]!)
  other.connection.id = 'second'
  other.connection.billing = { kind: 'metered' }
  settings.connections.push(other)
  settings.modelFavorites = [{ connectionId: 'second', model: 'fixture-model' }]
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockResolvedValue(settings)
  vi.mocked(api.submissions).mockResolvedValue([{ submissionId: 'q', workspaceId: 'workspace', conversationId: 'a',
    state: 'queued', mode: 'queue', text: '待处理', documents: [], attachments: [], createdAt: 2, updatedAt: 2,
    model: { provider: 'fixture-provider', model: 'another-model', accountId: 'other', billing: 'subscription' } }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  const queued = await screen.findByRole('article', { name: '待处理消息' })
  expect(screen.getByLabelText('当前模型')).toHaveTextContent('Token Plan · fixture-model')
  expect(screen.getByLabelText('当前模型')).not.toHaveTextContent('teacher-account')
  expect(queued).toHaveTextContent('fixture-provider · another-model')
  expect(queued).not.toHaveTextContent('订阅')
})

it('shows all account models immediately, pins favorites first, and searches without auto-favoriting OAuth models', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const current = settingsView(true)
  const account = '123e4567-e89b-12d3-a456-426614173762'
  current.connections[0]!.connection.provider = 'openai'
  current.connections[0]!.connection.protocol = 'chatgpt-responses'
  current.connections[0]!.connection.accountId = account
  current.connections[0]!.connection.auth.kind = 'oauth'
  current.modelFavorites = [{ connectionId: 'connection', model: 'gpt-6-sol' }]
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockResolvedValue(current)
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: ['gpt-6-astra', 'gpt-6-luna', 'gpt-6-sol', ...Array.from({ length: 6 }, (_, index) => `older-${index}`)]
      .map(id => ({ id, description: 'Provider description' })),
    capabilitiesVerified: false, source: 'live', checkedAt: '2026-09-25T00:00:00.000Z' })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  const menu = screen.getByRole('group', { name: '对话模型选择' })
  await within(menu).findByText(/日常创作与开发/)
  const list = within(menu).getByRole('group', { name: '全部连接与模型' })
  expect(within(menu).queryByRole('group', { name: '推理强度' })).toBeNull()
  expect(menu.children[1]).toBe(list)
  expect(list).toContainElement(within(menu).getByRole('button', { name: /gpt-6-solopenai/ }))
  expect(list).not.toContainElement(within(menu).getByRole('button', { name: '管理模型与连接…' }))
  expect(menu).toHaveTextContent('ChatGPT 账号 · 尾号 3762')
  expect(menu).not.toHaveTextContent(account)
  expect(menu).toHaveTextContent('目录能力未验证')
  expect(within(list).getByRole('button', { name: /gpt-6-lunaopenai/ })).toBeVisible()
  expect(within(list).getByRole('button', { name: /gpt-6-astraopenai/ })).toBeVisible()
  expect(within(menu).getByRole('textbox', { name: '搜索模型' })).toBeVisible()
  expect(within(list).getAllByRole('button')[0]).toHaveTextContent('gpt-6-sol')
  expect(settingsAPI.setModelFavorite).not.toHaveBeenCalled()
  const groups = within(menu).getByRole('group', { name: '全部连接与模型' })
  expect(within(groups).getByRole('group', { name: /连接 openai/ })).toHaveTextContent('简单、快速的任务')
  expect(groups).toHaveTextContent('复杂任务与架构分析')
  fireEvent.change(within(menu).getByRole('textbox', { name: '搜索模型' }), { target: { value: 'older-4' } })
  expect(within(groups).getByRole('button', { name: /older-4openai/ })).toBeInTheDocument()
  expect(within(groups).queryByRole('button', { name: /gpt-6-solopenai/ })).toBeNull()
  expect(api.send).not.toHaveBeenCalled()
})

it('persists favorites by route without switching models, keeps them through directory failure, and preserves preferences on save failure', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.profile.roles.conversation!.parameters = { temperature: 0.4 }
  const alternate = structuredClone(current.connections[0]!)
  alternate.connection.id = 'alternate'
  alternate.connection.provider = 'second-provider'
  alternate.connection.billing.kind = 'subscription'
  current.connections.push(alternate)
  const selected = structuredClone(current.profile.roles)
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.discoverModels).mockImplementation(async id => {
    if (id === 'connection') throw new Error('directory-unavailable')
    return { connectionId: id, connectionRevision: 1, models: [{ id: 'fixture-model' }], capabilitiesVerified: false,
      source: 'live', checkedAt: '2026-10-03T00:00:00.000Z' }
  })
  vi.mocked(settingsAPI.setModelFavorite).mockImplementation(async ({ connectionId, model, favorite }) => {
    const remaining = (current.modelFavorites ?? []).filter(value => value.connectionId !== connectionId || value.model !== model)
    current = { ...current, modelFavorites: favorite ? [...remaining, { connectionId, model }] : remaining }
    return structuredClone(current.modelFavorites!)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  let menu = screen.getByRole('group', { name: '对话模型选择' })
  expect(within(menu).getByRole('button', { name: /fixture-modelfixture-provider/ })).toBeVisible()
  const originalGroup = within(menu).getByRole('group', { name: /连接 fixture-provider/ })
  fireEvent.click(within(originalGroup).getByRole('button', { name: /收藏 fixture-model/ }))
  await waitFor(() => expect(within(originalGroup).getByRole('button', { name: /取消收藏 fixture-model/ })).toBeEnabled())
  const otherGroup = within(menu).getByRole('group', { name: /连接 second-provider/ })
  fireEvent.click(await within(otherGroup).findByRole('button', { name: /收藏 fixture-model/ }))
  await waitFor(() => expect(current.modelFavorites).toEqual([
    { connectionId: 'connection', model: 'fixture-model' }, { connectionId: 'alternate', model: 'fixture-model' },
  ]))
  expect(menu.querySelector('button button')).toBeNull()
  expect(settingsAPI.saveProfile).not.toHaveBeenCalled()
  expect(current.profile.roles).toEqual(selected)
  expect(within(menu).getByRole('group', { name: '全部连接与模型' }).querySelectorAll('.execution-assistant__model-option')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  menu = screen.getByRole('group', { name: '对话模型选择' })
  const favoriteList = within(menu).getByRole('group', { name: '全部连接与模型' })
  expect(within(favoriteList).getByRole('button', { name: /fixture-modelfixture-provider/ })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(within(favoriteList).getByRole('button', { name: /取消收藏 fixture-model · fixture-provider/ }))
  await waitFor(() => expect(current.modelFavorites).toEqual([{ connectionId: 'alternate', model: 'fixture-model' }]))
  expect(current.profile.roles).toEqual(selected)
  vi.mocked(settingsAPI.setModelFavorite).mockRejectedValueOnce(new Error('save-failed'))
  fireEvent.click(within(favoriteList).getByRole('button', { name: /取消收藏 fixture-model · second-provider/ }))
  await within(menu).findByRole('alert')
  expect(menu).toHaveTextContent('收藏未保存；原偏好保留')
  expect(within(favoriteList).getByRole('button', { name: /fixture-modelsecond-provider/ })).toBeInTheDocument()
  expect(current.modelFavorites).toEqual([{ connectionId: 'alternate', model: 'fixture-model' }])
  expect(current.profile.roles).toEqual(selected)
  expect(api.send).not.toHaveBeenCalled()
})

it('shows favorites for revoked or missing connections as unavailable without changing the current role', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  const current = settingsView(true)
  const revoked = structuredClone(current.connections[0]!)
  revoked.connection.id = 'revoked'
  revoked.revoked = true
  current.connections.push(revoked)
  current.modelFavorites = [{ connectionId: 'revoked', model: 'saved-model' }, { connectionId: 'removed', model: 'missing-model' }]
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockResolvedValue(current)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('fixture-model'))
  fireEvent.click(screen.getByRole('button', { name: '切换模型' }))
  const favorites = screen.getByRole('group', { name: '全部连接与模型' })
  expect(within(favorites).getByRole('button', { name: /saved-modelfixture-provider/ })).toBeDisabled()
  expect(within(favorites).getByRole('button', { name: /missing-modelremoved/ })).toBeDisabled()
  expect(favorites).toHaveTextContent('连接不可用')
  expect(settingsAPI.saveProfile).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it('maps DeepSeek reasoning off, restored low, and default from the UI while preserving unrelated advanced parameters', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.connections[0]!.connection.provider = 'teamorouter'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'deepseek-flash',
    parameters: { thinking: { type: 'enabled', extra: 'keep' }, reasoning_effort: 'max', temperature: 0.4 } }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('deepseek-flash'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  fireEvent.click(within(screen.getByRole('group', { name: '推理强度' })).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ thinking: { type: 'disabled', extra: 'keep' }, temperature: 0.4 }))
  await waitFor(() => expect(screen.queryByRole('group', { name: '思考强度选择' })).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  let effort = screen.getByRole('group', { name: '推理强度' })
  expect(within(effort).getByRole('button', { name: '关闭' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(effort).getByRole('button', { name: '默认' })).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(within(effort).getByRole('button', { name: '低' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ thinking: { type: 'enabled', extra: 'keep' }, reasoning_effort: 'low', temperature: 0.4 }))
  await waitFor(() => expect(screen.queryByRole('group', { name: '思考强度选择' })).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  effort = screen.getByRole('group', { name: '推理强度' })
  expect(within(effort).getByRole('button', { name: '低' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(within(effort).getByRole('button', { name: '默认' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ thinking: { extra: 'keep' }, temperature: 0.4 }))
  expect(api.send).not.toHaveBeenCalled()
})

it('does not present historical folder bindings as current workspace session constraints', async () => {
  const old = { ...conversation('a', '历史会话', '历史草稿'), home: { kind: 'file' as const, path: 'Unit/deleted.md', workspaceId: 'workspace', missing: true as const } }
  const { api, state } = executionFixture([old, conversation('b', '平行会话', '另一稿')])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  expect(await screen.findByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('历史草稿')
  expect(screen.queryByText(/所属文件已删除/)).toBeNull()
  expect(screen.queryByRole('button', { name: /Unit\/deleted/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '平行会话' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一稿'))
  expect(state.get('a')!.home).toEqual(old.home)
})

it('automatically maps catalog Claude effort to Messages controls on the same metered connection', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.connections[0]!.connection.baseURL = 'https://api.teamorouter.com/v1'
  current.connections[0]!.connection.billing.kind = 'metered'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'claude-opus-4-6', parameters: { temperature: 0.4 } }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.discoverModels).mockResolvedValue({ connectionId: 'connection', connectionRevision: 1,
    models: [{ id: 'claude-opus-4-6', metadata: { id: 'claude-opus-4-6', provider: 'anthropic', reasoning: { kind: 'effort', efforts: ['low', 'high', 'max'] } }, metadataSource: 'models.dev' }],
    capabilitiesVerified: false, source: 'live', checkedAt: '2026-10-03T00:00:00.000Z' })
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('claude-opus-4-6'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const group = screen.getByRole('group', { name: '推理强度' })
  fireEvent.click(await within(group).findByRole('button', { name: '最高' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ temperature: 0.4, thinking: { type: 'adaptive' }, output_config: { effort: 'max' } }))
  expect(current.connections[0]!.connection).toMatchObject({ protocol: 'openai-chat', billing: { kind: 'metered' } })
  expect(api.send).not.toHaveBeenCalled()
})

it('selects a searchable capability reference for an unknown alias without JSON or changing its request model', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.connections[0]!.connection.baseURL = 'https://api.teamorouter.com/v1'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'private-alias', parameters: { temperature: 0.4, thinking: { type: 'enabled', budget_tokens: 12000 } } }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.knownModels).mockResolvedValue([{ id: 'anthropic/claude-opus-4-6', provider: 'another-router', reasoning: { kind: 'effort', efforts: ['none', 'low', 'high'] } },
    { id: 'claude-opus-4-6', provider: 'anthropic', reasoning: { kind: 'effort', efforts: ['low', 'high', 'max'] } }, { id: 'gpt-5.4-mini', provider: 'openai' }])
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('private-alias'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const reference = await screen.findByLabelText('参考型号')
  await within(reference).findByRole('option', { name: 'claude-opus-4-6' })
  fireEvent.change(screen.getByLabelText('搜索参考型号'), { target: { value: 'claude' } })
  expect(within(reference).queryByRole('option', { name: 'gpt-5.4-mini' })).toBeNull()
  fireEvent.change(reference, { target: { value: 'anthropic/claude-opus-4-6' } })
  await waitFor(() => expect(current.profile.roles.conversation).toMatchObject({ model: 'private-alias', capabilityModel: 'anthropic/claude-opus-4-6', parameters: { temperature: 0.4 } }))
  expect(within(screen.getByRole('group', { name: '推理强度' })).queryByRole('button', { name: '关闭' })).toBeNull()
  fireEvent.click(await within(screen.getByRole('group', { name: '推理强度' })).findByRole('button', { name: '高' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ temperature: 0.4, thinking: { type: 'adaptive' }, output_config: { effort: 'high' } }))
  expect(current.profile.roles.conversation?.model).toBe('private-alias')
  expect(current.profile.roles.conversation?.connectionId).toBe('connection')
  expect(api.send).not.toHaveBeenCalled()
})

it('sets Haiku thinking tokens directly and supports disabling or default without fabricating a task limit', async () => {
  const { api } = executionFixture([conversation('a', '课堂讨论')])
  let current = settingsView(true)
  current.connections[0]!.connection.baseURL = 'https://api.teamorouter.com/v1'
  current.profile.roles.conversation = { connectionId: 'connection', model: 'claude-haiku-4-5', parameters: { temperature: 0.4 } }
  const settingsAPI = settingsFixture(true)
  vi.mocked(settingsAPI.read).mockImplementation(async () => structuredClone(current))
  vi.mocked(settingsAPI.saveProfile).mockImplementation(async input => {
    current = { ...current, profile: { ...current.profile, revision: current.profile.revision + 1, roles: input.roles } }
    return structuredClone(current.profile)
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByLabelText('当前模型')).toHaveTextContent('claude-haiku-4-5'))
  fireEvent.click(screen.getByRole('button', { name: '切换思考强度' }))
  const group = screen.getByRole('group', { name: '思考 token 设置' })
  expect(within(group).getByRole('button', { name: '开启思考' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('思考 token 数'), { target: { value: '12000' } })
  fireEvent.click(within(group).getByRole('button', { name: '开启思考' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ temperature: 0.4, thinking: { type: 'enabled', budget_tokens: 12000 } }))
  fireEvent.click(within(group).getByRole('button', { name: '关闭思考' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ temperature: 0.4, thinking: { type: 'disabled' } }))
  fireEvent.click(within(group).getByRole('button', { name: '默认' }))
  await waitFor(() => expect(current.profile.roles.conversation?.parameters).toEqual({ temperature: 0.4 }))
  expect(api.send).not.toHaveBeenCalled()
})


it('workflow bare command keeps the durable draft and asks for a goal before preparing or sending', async () => {
  const { api, state } = executionFixture([conversation('a', 'Workflow 目标', '/workflow')])
  const prepare = vi.fn(async () => true)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={prepare} />)
  const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(input).toHaveValue('/workflow'))
  fireEvent.keyDown(input, { key: 'Enter' })
  await screen.findByText('请在 /workflow 后填写任务目标。')
  expect(input).toHaveValue('/workflow')
  expect(state.get('a')!.inputDraft).toBe('/workflow')
  expect(api.send).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled()
  expect(state.get('a')!.runIndex.builtinRunIds).toEqual([])
})

it('runs the reviewed studio graph with an explicit draft, refuses a duplicate and keeps the ACK retry permission', async () => {
  restoreLegacyBoard(workspace.workspaceId)
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'workspace')
  const { api } = executionFixture([conversation('a', '画布', '保留参考文献')])
  vi.mocked(api.send).mockRejectedValueOnce(new Error('网络中断'))
  api.submission = vi.fn(async () => { throw new Error('尚无法核实') })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.click(screen.getByLabelText('打开工作流画布'))
  fireEvent.click(await screen.findByText('运行流程', {}, { timeout: 5000 }))
  expect(screen.getByText('确认运行')).toBeDisabled()
  fireEvent.click(screen.getByLabelText('将当前草稿加入共同要求一并发送'))
  fireEvent.click(screen.getByText('确认运行'))
  const confirm = await screen.findByText('用同一提交确认')
  const request = vi.mocked(api.send).mock.calls[0][0]
  expect(request).toMatchObject({ orchestration: 'workflow', permission: 'workspace', studioPlan: { brief: '保留参考文献' } })
  expect(request.studioPlan?.nodes[2].needs).toEqual(request.studioPlan?.nodes.slice(0, 2).map(node => node.id))
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await screen.findByText(/此工作流还没有回执/)
  expect(api.send).toHaveBeenCalledOnce()
  fireEvent.click(confirm)
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.send).mock.calls[1][0]).toMatchObject({ submissionId: request.submissionId, permission: 'workspace', studioPlan: request.studioPlan })
})

it('does not let a fresh Studio delivery filename bypass a missing acknowledgement', async () => {
  restoreLegacyBoard(workspace.workspaceId, 'data')
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'workspace')
  const { api } = executionFixture([conversation('a', '画布', '')])
  vi.mocked(api.send).mockRejectedValueOnce(new Error('网络中断'))
  api.submission = vi.fn(async () => { throw new Error('尚无法核实') })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByLabelText('打开工作流画布')).toBeEnabled())
  fireEvent.click(screen.getByLabelText('打开工作流画布'))
  fireEvent.click(await screen.findByText('运行流程', {}, { timeout: 5000 }))
  fireEvent.click(screen.getByText('确认运行'))
  await screen.findByText('用同一提交确认')
  const original = vi.mocked(api.send).mock.calls[0]![0]
  expect(original.studioPlan?.delivery?.nodes).toHaveLength(1)
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '' } })
  fireEvent.click(screen.getByLabelText('打开工作流画布'))
  fireEvent.click(await screen.findByText('运行流程'))
  expect(screen.getByRole('checkbox', { name: /\.xlsx$/ }).parentElement?.textContent).not.toContain(original.studioPlan!.delivery!.key)
  fireEvent.click(screen.getByText('确认运行'))
  await screen.findByText(/此工作流还没有回执/)
  expect(api.send).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('用同一提交确认'))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.send).mock.calls[1]![0]).toMatchObject({ submissionId: original.submissionId, studioPlan: original.studioPlan })
})

it('keeps original studio composer input on document preparation failure', async () => {
  restoreLegacyBoard(workspace.workspaceId)
  const { api } = executionFixture([conversation('a', '画布', '未完成草稿')])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => false} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.click(screen.getByLabelText('打开工作流画布'))
  fireEvent.click(await screen.findByText('运行流程', {}, { timeout: 5000 }))
  fireEvent.click(screen.getByLabelText('将当前草稿加入共同要求一并发送'))
  fireEvent.click(screen.getByText('确认运行'))
  await screen.findByText(/引用文档的输入尚未同步/)
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('未完成草稿')
  expect(api.send).not.toHaveBeenCalled()
})

it('puts only the selected Excel display values into the normal message text', async () => {
  const path = 'C:/workspace/报名.xlsx'
  const { api } = executionFixture([conversation('a', '网页', '生成一页报名简报')])
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], path)
  officeFocus.updateLocation(path, { sheet: '原表', range: 'A1:B2' })
  try {
    const view = render(<XlsxChartSourceTabs value={[{ id: 'sheet', kind: 'spreadsheet', name: '报名.xlsx', path, dirty: false, lesson: null,
      officeSnapshot: { binding: { path, bindingVersion: 1, fileVersion: 'v1' }, bytes: new Uint8Array(),
        history: { undoDepth: 0, redoDepth: 0, entries: [] },
        inspection: { format: 'xlsx', sheets: [{ name: '原表', part: 'xl/worksheets/sheet1.xml', cells: [
          { cell: 'A1', value: '班级' }, { cell: 'B1', value: '报名率' }, { cell: 'A2', value: '乙班' },
          { cell: 'B2', formula: 'C2/60', value: 0.7, display: '70.0%' }, { cell: 'C2', value: 42 },
        ] }] } } }]}>
      <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} prepareSend={async () => true} captureDocuments={async () => []} />
    </XlsxChartSourceTabs>)
    const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
    await waitFor(() => expect(input).toHaveValue('生成一页报名简报'))
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '把 Excel 选区数值放入消息' }))
    expect(api.send).not.toHaveBeenCalled()
    expect((input as HTMLTextAreaElement).value).toContain('乙班\t70.0%')
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
    const page = vi.mocked(api.send).mock.calls[0][0]
    expect(page.text.replaceAll('\r\n', '\n')).toBe('生成一页报名简报\n\n报名.xlsx · 原表!A1:B2\n班级\t报名率\n乙班\t70.0%')
    expect(page.documents).toEqual([])
    expect(page.fileContext?.references).toMatchObject([{ path, scope: 'range', focus: { sheet: '原表', range: 'A1:B2' } }])
    view.unmount()
  } finally { officeFocus.setOpenFiles([], null) }
})

it('attaches a chosen workspace image result to a message only after selection, with the original and normal preview and removal', async () => {
  const original = conversation('a', '新网页', '用选好的图做一页展览介绍')
  const { api, state } = executionFixture([original])
  const ref = { kind: 'job', workspaceId: 'workspace', conversationId: 'previous', runId: 'run', jobId: 'job', resourceId: 'pic' }
  const choices = vi.fn(async () => [{ kind: 'generate', ref, width: 1280, height: 720 }])
  const full = deferred<{ bytes: Uint8Array; mimeType: string }>()
  const bytes = Uint8Array.of(4, 5, 6)
  const readChoice = vi.fn(async (_ref: typeof ref, thumbnail: boolean) => thumbnail ? { bytes: Uint8Array.of(1), mimeType: 'image/jpeg' } : full.promise)
  const snapshot = { id: '11111111-1111-4111-8111-111111111111', name: '图片成果 1280×720.png', source: { kind: 'file' }, gaps: [],
    representations: [{ id: 'image', kind: 'image', mediaType: 'image/png',
      provenance: { originalDigest: 'a'.repeat(64), originalByteLength: bytes.length, producer: 'original-v1', complete: true, downsampled: false } }] }
  const receive = vi.fn(async () => snapshot)
  const readRepresentation = vi.fn(async () => ({ bytes }))
  vi.stubGlobal('URL', class extends URL { static createObjectURL = () => 'blob:image'; static revokeObjectURL = vi.fn() })
  vi.stubGlobal('desktopAPI', {
    imageResults: { choices, readChoice, subscribe: () => () => {}, list: async () => [] },
    attachments: { receive, readRepresentation, snapshot: async () => snapshot, cancel: async () => {} },
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(input).toHaveValue(original.inputDraft))
  const openPicker = async () => {
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '从图片成果添加' }))
    return screen.findByRole('button', { name: '使用生成图 1' })
  }
  expect(choices).not.toHaveBeenCalled()
  const option = await openPicker()
  expect(choices).toHaveBeenCalledWith('workspace')
  await waitFor(() => expect(readChoice.mock.calls).toEqual([[ref, true]]))
  expect(receive).not.toHaveBeenCalled()
  fireEvent.click(option)
  expect(readChoice).toHaveBeenCalledWith(ref, false)
  const send = screen.getByRole('button', { name: '发送' })
  expect(send).toBeDisabled()
  await act(async () => full.resolve({ bytes, mimeType: 'image/png' }))
  await waitFor(() => expect(state.get('a')!.inputAttachments).toHaveLength(1))
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ bytes, mediaType: 'image/png', source: 'file', name: snapshot.name }))
  fireEvent.click(screen.getByText(snapshot.name))
  fireEvent.click(screen.getByRole('button', { name: '预览材料内容' }))
  await screen.findByRole('dialog', { name: '附件预览：' + snapshot.name })
  expect(readRepresentation).toHaveBeenCalledWith(snapshot.id, 'image')
  fireEvent.click(screen.getByRole('button', { name: '关闭预览' }))
  fireEvent.click(screen.getByRole('button', { name: '移除附件 ' + snapshot.name }))
  await waitFor(() => expect(state.get('a')!.inputAttachments).toEqual([]))
  fireEvent.click(await openPicker())
  await waitFor(() => expect(state.get('a')!.inputAttachments).toHaveLength(1))
  await waitFor(() => expect(send).toBeEnabled())
  expect(api.send).not.toHaveBeenCalled()
  fireEvent.click(send)
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: original.inputDraft, documents: [],
    attachments: [{ attachmentId: snapshot.id, representationId: 'image', role: 'reference', delivery: 'inline' }] })
})

it('keeps a single normal send action for webpage requests with an active document and image', async () => {
  const original = conversation('a', '新网页', '  生成网页介绍展览\n用这张照片  ')
  original.inputAttachments = [{ attachmentId: '11111111-1111-4111-8111-111111111111', representationId: 'image', delivery: 'inline', role: 'reference' }]
  const { api } = executionFixture([original])
  const prepareSend = vi.fn(async () => true)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} prepareSend={prepareSend}
    captureDocuments={async () => [{ documentId: 'active', epoch: 'epoch', revision: 2, writable: [{ kind: 'document' }] }]} />)
  await screen.findByLabelText('本条消息的引用')
  expect(screen.queryByRole('button', { name: '生成网页' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  const request = vi.mocked(api.send).mock.calls[0][0]
  expect(request).toMatchObject({ text: original.inputDraft, attachments: original.inputAttachments, documents: [{ documentId: 'active' }], mode: 'queue' })
  expect(request).not.toHaveProperty('directOutput')
  expect(prepareSend).toHaveBeenCalledOnce()
  const composer = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(composer).toHaveValue(''))
  fireEvent.change(composer, { target: { value: '接着普通聊天' } })
  fireEvent.keyDown(composer, { key: 'Enter' })
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.send).mock.calls[1][0]).not.toHaveProperty('directOutput')
  expect(vi.mocked(api.send).mock.calls[1][0].documents[0]?.documentId).toBe('active')
})

it('workflow send preserves the original text, attachments, document references and permission without making the next input a mode', async () => {
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'read-only')
  const original = conversation('a', 'Workflow 材料', '/workflow 根据材料整理方案')
  original.inputAttachments = [{ attachmentId: '11111111-1111-4111-8111-111111111111', representationId: 'source', delivery: 'source', role: 'reference' }]
  original.frozenContextRefs = [{ contextRefId: 'selected-document', referenceId: 'selected-document', pinned: true,
    documentId: 'document-a', epoch: 'epoch-a', revision: 2, writeScope: [], selection: [{ kind: 'markdown-range', from: 0, to: 2 }] }]
  const { api } = executionFixture([original])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  expect(screen.queryByRole('button', { name: '生成网页' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: original.inputDraft, orchestration: 'workflow', permission: 'read-only',
    attachments: original.inputAttachments, documents: [{ documentId: 'document-a', epoch: 'epoch-a', revision: 2, writable: [],
      referenceId: 'selected-document', pinned: true, selection: [{ kind: 'markdown-range', from: 0, to: 2 }] }] })
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue(''))
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '这条普通输入' } })
  fireEvent.click(screen.getByRole('button', { name: '加入队列' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.send).mock.calls[1][0].orchestration).toBeUndefined()
})

it('workflow refuses adjustment of a running task and retains the same draft for the existing queue action', async () => {
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'workspace')
  const active = conversation('a', 'Workflow 正在执行', '/workflow 完成下一项任务')
  active.runIndex.builtinRunIds.push('run')
  const { api, state } = executionFixture([active])
  vi.mocked(api.run).mockResolvedValue(run('a'))
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const adjust = await screen.findByRole('button', { name: '调整当前任务' })
  await waitFor(() => expect(adjust).toBeEnabled())
  fireEvent.click(adjust)
  await screen.findByText('/workflow 用于新任务；请使用“加入队列”提交，当前草稿已保留。')
  expect(api.send).not.toHaveBeenCalled(); expect(api.stop).not.toHaveBeenCalled()
  expect(state.get('a')!.inputDraft).toBe(active.inputDraft)
  fireEvent.click(screen.getByRole('button', { name: '加入队列' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ text: active.inputDraft, mode: 'queue', orchestration: 'workflow' })
})

it('workflow refuses the ACP branch before submitAcp and keeps its draft without switching the selected agent', async () => {
  const { api, state } = executionFixture([conversation('a', 'Workflow 原生入口', '/workflow 整理研究')])
  api.acp = vi.fn(async () => ({ snapshot: nativeSnapshot(), conversation: structuredClone(state.get('a')!) }))
  api.sendAcp = vi.fn(async () => { throw new Error('must not invoke native agent') })
  const prepare = vi.fn(async () => true)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={prepare} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  expect(screen.queryByRole('button', { name: '生成网页' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await screen.findByText('/workflow 需要果铃内置入口；请切回果铃内置后发送，当前草稿已保留。')
  expect(api.sendAcp).not.toHaveBeenCalled(); expect(api.send).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled()
  expect(vi.mocked(api.acp).mock.calls.some(([input]) => input.action === 'select')).toBe(false)
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('/workflow 整理研究')
  expect(state.get('a')!.inputDraft).toBe('/workflow 整理研究')
})

it('sends a text-only adjustment on the existing task without capturing temporary targets, new materials or a new model route', async () => {
  // A legacy accepted run keeps workspace authority; steering must retain that saved mode.
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'workspace')
  const active = conversation('a', '原任务正在执行', '改变后续要求')
  active.runIndex.builtinRunIds.push('run')
  const { api } = executionFixture([active])
  vi.mocked(api.run).mockResolvedValue(run('a'))
  api.prepareDocuments = vi.fn(async () => { throw new Error('A steering input must not prepare a new document grant') })
  const prepareSend = vi.fn(async () => false)
  const captureMaterials = vi.fn(async () => { throw new Error('A steering input must not capture new materials') })
  const settingsAPI = settingsFixture(false) // The original run still owns its frozen route.
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={vi.fn(async () => [{ documentId: 'temporary', epoch: 'temporary-epoch', revision: 1, writable: [{ kind: 'document' as const }] }])}
    captureMaterials={captureMaterials} prepareSend={prepareSend} />)
  const adjust = await screen.findByRole('button', { name: '调整当前任务' })
  await waitFor(() => expect(adjust).toBeEnabled())
  const settingsReads = vi.mocked(settingsAPI.read).mock.calls.length
  fireEvent.click(adjust)
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect(vi.mocked(api.send).mock.calls[0][0]).toMatchObject({ mode: 'adjust', text: '改变后续要求', documents: [], attachments: [], permission: 'workspace' })
  expect(vi.mocked(api.send).mock.calls[0][0].disclosedSettings).toBeUndefined()
  expect(api.stop).not.toHaveBeenCalled(); expect(api.prepareDocuments).not.toHaveBeenCalled()
  expect(prepareSend).not.toHaveBeenCalled(); expect(captureMaterials).not.toHaveBeenCalled()
  expect(settingsAPI.read).toHaveBeenCalledTimes(settingsReads)
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue(''))
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '新授权应加入队列' } })
  fireEvent.click(screen.getByRole('button', { name: '权限：完全访问（工作空间）' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: /只读/ }))
  expect(screen.getByRole('button', { name: '调整当前任务' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '加入队列' })).toBeEnabled()
})

it('follows HTML pages and selected objects without putting the locator in the draft or granting writes', async () => {
  const { api } = executionFixture([{ ...conversation('sample', '示范'), inputDraft: '保留原要求' }])
  const identity = { documentId: 'web', epoch: 'current', revision: 2 }
  const snapshot = { ...identity, model: { kind: 'text', source: '<canvas></canvas>', resources: { assets: {}, components: {} } } } as DocumentSnapshot
  const page = { index: 1, count: 5, title: '例句拆解' }
  const element = { label: '标题 · 定语从句', location: '{"selector":"main > h1"}' }
  workbenchSelection.setHtmlFocus('web', { ...identity, page })
  try {
    render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
      captureDocuments={async () => [captureDocumentReference(snapshot, false)]} prepareSend={async () => true} />)
    const input = await screen.findByDisplayValue('保留原要求')
    await waitFor(() => expect(document.body.textContent).toContain('第 2 页'))
    await act(async () => workbenchSelection.setHtmlFocus('web', { ...identity, page, element }))
    await waitFor(() => expect(document.body.textContent).toContain('标题 · 定语从句'))
    expect(input).toHaveValue('保留原要求')
    expect(document.body.textContent).not.toContain('main > h1')
    expect(api.send).not.toHaveBeenCalled()
    const send = screen.getByRole('button', { name: '发送' })
    await waitFor(() => expect(send).toBeEnabled())
    fireEvent.click(send)
    await waitFor(() => expect(api.send).toHaveBeenCalledWith(expect.objectContaining({
      text: '保留原要求', documents: [expect.objectContaining({ ...identity, htmlFocus: { page, element }, writable: [] })],
    })))
  } finally { workbenchSelection.setHtmlFocus('web', null) }
})

it('appends a hand-edit example to the main draft without submitting or losing the original input', async () => {
  const { api } = executionFixture([{ ...conversation('sample', '示范'), inputDraft: '保留封面' }])
  const target = { kind: 'markdown-range' as const, from: 0, to: 2 }
  const selection = { documentId: 'example', epoch: 'current', revision: 1, targets: [target], label: '标题' }
  const snapshot = { ...selection, model: { kind: 'markdown', source: '标题', resources: { assets: {}, components: {} } } }
  vi.stubGlobal('desktopAPI', { documents: { read: async () => snapshot, subscribe: () => () => {} } })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const input = await screen.findByDisplayValue('保留封面')
  await act(async () => workbenchSelection.addToDraft(selection))
  expect(input).toHaveValue('保留封面')
  await act(async () => workbenchSelection.addToDraft(selection, '手改示范 · 标题左移 24 px'))
  await waitFor(() => expect(input).toHaveFocus())
  expect(input).toHaveValue('保留封面\n\n手改示范 · 标题左移 24 px')
  expect(api.draft).toHaveBeenLastCalledWith(expect.objectContaining({
    text: '保留封面\n\n手改示范 · 标题左移 24 px',
    documents: [expect.objectContaining({ pinned: true, selection: [target] })],
  }))
  expect(api.send).not.toHaveBeenCalled()
})

it.each([false, true])('keeps GLX focus when drafting and can explicitly replace it with the visible selection (%s)', async replace => {
  const { api } = executionFixture([conversation('glx-draft', '起草')])
  const focus = { pageId: 'A', blockIds: ['A1'] }
  const capture = vi.fn(async () => [{ documentId: 'book', epoch: 'e', revision: 4, writable: [{ kind: 'document' as const }], glxSelection: { ...focus },
    canvasPoint: { surfaceId: focus.pageId, stateId: null, x: 12, y: 33, epoch: 'e', revision: 4, rendered: focus.pageId + ' 标题' } }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={capture} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: /移除引用.*所选内容块/ })
  expect(screen.queryByRole('button', { name: /移除引用.*当前页面/ })).toBeNull()
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(input, { target: { value: '请修改主标题' } })
  focus.pageId = 'B'; focus.blockIds = ['B2']
  await act(async () => workbenchSelection.glxFocusChanged())
  const useCurrent = await screen.findByRole('button', { name: '改用当前选择' })
  if (replace) fireEvent.click(useCurrent)
  expect(input).toHaveValue('请修改主标题')
  const send = screen.getByRole('button', { name: '发送' })
  await waitFor(() => expect(send).toBeEnabled())
  fireEvent.click(send)
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  const chosen = replace ? { surfaceId: 'B', instanceId: 'B2' } : { surfaceId: 'A', instanceId: 'A1' }
  expect(vi.mocked(api.send).mock.calls[0]![0].documents).toMatchObject([{
    selection: [{ kind: 'course-instance', ...chosen }], writable: [{ kind: 'document' }], revision: 4,
    canvasPoint: { surfaceId: chosen.surfaceId, rendered: chosen.surfaceId + ' 标题' },
  }])
})

it.each([false, true])('removing the last GLX reference leaves this message unbound after a focus refresh (switched: %s)', async switched => {
  const { api } = executionFixture([conversation('glx-remove', '移除引用')])
  let documentId = 'book'
  const capture = async () => [{ documentId, epoch: 'e', revision: 4, writable: [{ kind: 'document' as const }],
    glxSelection: { pageId: 'A', blockIds: [] } }]
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={capture} prepareSend={async () => true} />)
  const remove = await screen.findByRole('button', { name: /移除引用.*当前页面/ })
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(input, { target: { value: '只讨论这条消息' } })
  if (switched) {
    documentId = 'other'
    await act(async () => workbenchSelection.glxFocusChanged())
    await screen.findByRole('button', { name: '改用当前选择' })
  }
  fireEvent.click(remove)
  await waitFor(() => expect(api.draft).toHaveBeenCalled())
  expect(vi.mocked(api.draft).mock.calls.at(-1)?.[0].documents).toEqual([])
  await act(async () => workbenchSelection.glxFocusChanged())
  expect(screen.queryByRole('button', { name: /移除引用.*当前页面/ })).toBeNull()
  expect(input).toHaveValue('只讨论这条消息')
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  expect(vi.mocked(api.send).mock.calls[0]![0].documents).toEqual([])
})

it('uses GLX whole-work reference, independently appends pages and resumes following without changing permission', async () => {
  const { api } = executionFixture([conversation('glx-refs', '引用')])
  const focus = { pageId: 'A', blockIds: [] as string[] }
  const capture = vi.fn(async () => [{ documentId: 'book', epoch: 'e', revision: 4, writable: [{ kind: 'document' as const }], glxSelection: { ...focus } }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={capture} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: /移除引用.*当前页面/ })
  fireEvent.click(screen.getByLabelText(/切换引用范围.*当前页面/))
  fireEvent.click(screen.getByRole('button', { name: '全作' }))
  await screen.findByRole('button', { name: /移除引用.*全作/ })
  await waitFor(() => expect(vi.mocked(api.draft).mock.calls.at(-1)?.[0].documents).toMatchObject([{
    displayLabel: '全作', glxSelection: { pageId: 'A', blockIds: [] }, writable: [{ kind: 'document' }],
  }]))
  fireEvent.click(screen.getByRole('button', { name: /^固定 .*全作/ }))
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '看这两页' } })
  for (const pageId of ['A', 'B', 'B']) {
    focus.pageId = pageId
    await act(async () => workbenchSelection.glxFocusChanged())
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '引用当前页' }))
    await waitFor(() => expect(screen.getAllByRole('button', { name: /移除引用.*当前页面/ })).toHaveLength(pageId === 'A' ? 1 : 2))
  }
  await waitFor(() => expect(vi.mocked(api.draft).mock.calls.at(-1)?.[0].documents).toMatchObject([
    { displayLabel: '全作', pinned: true, writable: [{ kind: 'document' }] },
    { selection: [{ kind: 'course-surface', surfaceId: 'A' }], pinned: true },
    { selection: [{ kind: 'course-surface', surfaceId: 'B' }], pinned: true },
  ]))
  fireEvent.click(screen.getByRole('button', { name: '清空并恢复跟随' }))
  await waitFor(() => expect(screen.getAllByRole('button', { name: /移除引用.*当前页面/ })).toHaveLength(1))
  expect(screen.queryByRole('button', { name: /移除引用.*全作/ })).toBeNull()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('看这两页')
})

it('unpinning a second GLX reference keeps the unsent original and its neighboring references', async () => {
  const { api } = executionFixture([conversation('glx-unpin', '起草')])
  let pageId = 'A'
  const capture = async () => [{ documentId: 'book', epoch: 'e', revision: 4, writable: [],
    glxSelection: { pageId, blockIds: [pageId + '1'] } }]
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={capture} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: /移除引用.*所选内容块/ })
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '只读比较两页' } })
  pageId = 'B'
  await act(async () => workbenchSelection.glxFocusChanged())
  fireEvent.click(screen.getByRole('button', { name: '添加' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '引用当前页' }))
  const toggle = await screen.findByRole('button', { name: /取消固定.*当前页面/ })
  pageId = 'C'
  await act(async () => workbenchSelection.glxFocusChanged())
  fireEvent.click(toggle)
  await waitFor(() => expect(vi.mocked(api.draft).mock.calls.at(-1)?.[0].documents).toMatchObject([
    { selection: [{ surfaceId: 'A', instanceId: 'A1' }], writable: [], pinned: false },
    { selection: [{ surfaceId: 'B' }], writable: [], pinned: false },
  ]))
  expect(api.send).not.toHaveBeenCalled()
})

it('distinguishes pinned GLX pictures from two pages after a revision without rewriting the captures', async () => {
  const { api } = executionFixture([conversation('bridge', '纸桥')])
  const original = createNamedSelectionFixture()
  const project = modelToProjectData(original)
  project.deck.pages[0]!.title = '先猜猜'
  project.deck.pages.push({ ...project.deck.pages[0]!, id: 'trial', title: '看记录', path: 'trial.html' })
  project.deck.toc[0]!.pageIds.push('trial')
  project.files['trial.html'] = '<h1>看记录</h1>'
  project.canvas.states = []
  for (const [index, file] of ['flat.png', 'wave.png'].entries()) {
    const block = project.canvas.blocks[index]!
    block.pageId = project.deck.pages[index]!.id
    block.path = 'images/' + file
    project.files[block.path] = new Uint8Array([1])
  }
  const model = projectDataToGlxModel(project, original)
  const base = { documentId: 'book', epoch: 'e', revision: 5, writable: [] }
  const snapshot = { ...base, revision: 6, model, binding: { kind: 'file', path: 'C:/workspace/纸桥.glx' } }
  vi.stubGlobal('desktopAPI', { documents: { read: async () => snapshot } })
  const capture = async () => ['first', 'second'].map((id, index) => ({
    ...base, glxSelection: { pageId: project.deck.pages[index]!.id, blockIds: [id] },
  }))
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={capture} prepareSend={async () => true} />)
  for (const label of ['先猜猜 · flat.png', '看记录 · wave.png']) {
    fireEvent.click(await screen.findByRole('button', { name: '固定 纸桥.glx ' + label + ' 所选内容块' }))
    await screen.findByRole('button', { name: '取消固定 纸桥.glx ' + label + ' 所选内容块' })
  }
  for (const label of ['先猜猜 · flat.png', '看记录 · wave.png']) {
    expect(screen.getByLabelText('切换引用范围：纸桥.glx，' + label)).toHaveTextContent(label)
    expect(screen.getByRole('button', { name: '移除引用 纸桥.glx ' + label + ' 所选内容块' })).toBeVisible()
  }
  await waitFor(() => expect(vi.mocked(api.draft).mock.calls.at(-1)?.[0].documents).toMatchObject([
    { ...base, pinned: true, selection: [{ instanceId: 'first', surfaceId: 'start' }] },
    { ...base, pinned: true, selection: [{ instanceId: 'second', surfaceId: 'trial' }] },
  ]))
})

it('shows live project save status beside the original pinned media quote without changing that quote', async () => {
  const { api } = executionFixture([conversation('clip', '片段')])
  const model = createNamedSelectionFixture()
  const project = modelToProjectData(model)
  const base = { documentId: 'book', epoch: 'e', revision: 5, writable: [] }
  const head = { ...base, binding: { kind: 'file', path: 'C:/workspace/演示.glx' }, saving: false, dirty: true }
  let publish!: (event: { type: 'state'; head: typeof head }) => void
  vi.stubGlobal('desktopAPI', { documents: {
    read: async () => ({ ...head, model }), subscribe: (listen: typeof publish) => { publish = listen; return () => {} },
  } })
  const focus = { kind: 'media' as const, sourcePath: project.canvas.blocks[0]!.path, draft: true,
    pageId: 'start', blockId: 'first', range: '原片 0:00.900–0:01.400 · 海浪 · 第二段' }
  const capture = async () => glxFocusReferences(project, base, focus)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
    captureDocuments={capture} prepareSend={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: /^固定 .*原片.*截取时未应用/ }))
  await screen.findByRole('button', { name: /^取消固定 .*海浪/ })
  fireEvent.click(screen.getByLabelText(/切换引用范围.*原片/))
  await screen.findByText('当前稿尚未保存')
  // Neither initial capture nor switching back gets a subscription event.
  fireEvent.click(screen.getByRole('button', { name: '全作' }))
  fireEvent.click(await screen.findByLabelText(/切换引用范围.*全作/))
  fireEvent.click(screen.getByRole('button', { name: /^片段.*海浪/ }))
  fireEvent.click(await screen.findByLabelText(/切换引用范围.*原片/))
  expect(await screen.findByText('当前稿尚未保存')).toBeVisible()
  act(() => publish({ type: 'state', head: { ...head, revision: 6, dirty: false } }))
  await screen.findByText('当前稿已保存')
  expect(screen.getByText(/已引用.*0:00.900–0:01.400.*海浪.*截取时未应用/)).toBeVisible()
  expect(api.send).not.toHaveBeenCalled()
})

it('pins an exact passage next to a source line without losing the draft or taking write permission', async () => {
  const { api } = executionFixture([conversation('line-context', '原件引用')])
  const project = modelToProjectData(createNamedSelectionFixture())
  const path = 'list.html', html = '<p>同名</p>\r\n<p>同名</p>', from = html.lastIndexOf('同名')
  project.files[path] = html
  const base = { documentId: 'book', epoch: 'e', revision: 5, writable: [] }
  const capture = async () => {
    const focus = workbenchSelection.getGlxFocus('book')
    return focus ? glxFocusReferences(project, base, focus) : []
  }
  function Selection() {
    useGlxAiFocus({ kind: 'source', path, from, to: from + 2, text: '同名' })
    const add = useGlxPassageReference(path)
    return <button onClick={() => void add('同名', 3, 5)}>再引用第一段</button>
  }
  render(<><GlxAiDocument.Provider value="book"><Selection/></GlxAiDocument.Provider>
    <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)}
      captureDocuments={capture} prepareSend={async () => true} /></>)
  await screen.findByRole('button', { name: /移除引用.*源码.*list.html.*第 2 行/ })
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(input, { target: { value: '比较这两处' } })
  fireEvent.click(screen.getByText('再引用第一段'))
  await screen.findByRole('button', { name: /移除引用.*正文.*第 1 行/ })
  expect(input).toHaveValue('比较这两处')
  expect(workbenchSelection.getGlxFocus('book')?.kind).toBe('source')
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect(vi.mocked(api.send).mock.calls[0]![0].documents).toMatchObject([
    { selection: [{ kind: 'source-asset', path }], writable: [], displayLabel: expect.stringContaining('[' + from + ',' + (from + 2) + ')') },
    { selection: [{ kind: 'source-asset', path }], writable: [], displayLabel: expect.stringContaining('[3,5)') },
  ])
  expect(() => glxFocusReferences(project, base, { kind: 'source', path, from, to: from + 2, text: '改写' })).toThrow('重新选择')
  const [draft] = glxFocusReferences(project, base, { kind: 'source', path: 'new.ts', from: 0, to: 2, text: '草稿', draft: true })
  expect(draft?.selection).toBeUndefined()
  expect(draft?.displayLabel).toContain('未应用草稿')
})

it('keeps multiple gesture destinations as context without expanding write scope', () => {
  const project = modelToProjectData(createNamedSelectionFixture())
  project.deck.pages.push(...['left', 'right'].map(id => ({ ...project.deck.pages[0]!, id, title: id })))
  const [reference] = glxFocusReferences(project, { documentId: 'book', epoch: 'e', revision: 5, writable: [] },
    { kind: 'gesture', source: '图片', triggerLabel: '拖拽', destinations: ['left', 'right', 'left'] },
    { pageId: 'start', blockIds: ['first'] })
  expect(reference!.displayLabel).toContain('left / right')
  expect(reference!.selection).toEqual([
    { kind: 'course-instance', surfaceId: 'start', instanceId: 'first' },
    { kind: 'course-surface', surfaceId: 'left' }, { kind: 'course-surface', surfaceId: 'right' },
  ])
  expect(reference!.writable).toEqual([])
})

it('keeps the visible flow edge together while adding source cells to the same draft', async () => {
  const { api } = executionFixture([conversation('flow-context', '编排引用')])
  const project = modelToProjectData(createNamedSelectionFixture())
  project.deck.pages[0]!.title = '封面'
  project.deck.pages.push({ id: 'route', title: '详情', path: 'detail.html', width: 700, height: 400 })
  const base = { documentId: 'book', epoch: 'e', revision: 5, writable: [{ kind: 'document' as const }] }
  const capture = vi.fn(async () => {
    const focus = workbenchSelection.getGlxFocus('book')
    return focus ? glxFocusReferences(project, base, focus, { pageId: 'start', blockIds: ['second'] }) : []
  })
  const assistant = <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={capture} prepareSend={async () => true} />
  function MapSelection({ id, cell }: { id?: string; cell?: string }) {
    useGlxFlowFocus(id === 'edge' ? { id, kind: 'element', sourceId: 'link', source: '封面按钮', from: 'start', blockId: 'first',
      path: 'first.html', shared: 1, trigger: 'swipe-left', triggerLabel: '向左滑动', to: 'route' } : undefined, id === 'page' ? ['route'] : [])
    const append = useGlxAiFocus(cell ? { kind: 'binding', sourcePath: '预算.xlsx', sheet: '一月', range: cell,
      targetPath: 'detail.html', targetField: '合计' } : undefined)
    return <button onClick={() => void append()}>引用到助手</button>
  }
  const ui = (id?: string, cell?: string) => <><GlxAiDocument.Provider value="book"><MapSelection id={id} cell={cell}/></GlxAiDocument.Provider>{assistant}</>
  const view = render(ui())
  await screen.findByRole('button', { name: /移除引用.*全作/ })
  view.rerender(ui('page'))
  await screen.findByRole('button', { name: /移除引用.*当前页面/ })
  view.rerender(ui('edge'))
  await screen.findByRole('button', { name: /移除引用.*连线.*封面按钮.*向左滑动.*详情/ })
  expect(screen.getAllByRole('button', { name: /移除引用/ })).toHaveLength(1)
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(input, { target: { value: '用这两个格子说明跳转条件' } })
  for (const cell of ['C8', 'D3']) {
    view.rerender(ui('edge', cell))
    fireEvent.click(screen.getByText('引用到助手'))
    await screen.findByRole('button', { name: new RegExp('移除引用.*一月!' + cell) })
  }
  view.rerender(ui())
  expect(input).toHaveValue('用这两个格子说明跳转条件')
  expect(api.send).not.toHaveBeenCalled()
  expect(screen.getAllByRole('button', { name: /移除引用/ })).toHaveLength(3)
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  const submitted = vi.mocked(api.send).mock.calls[0]![0]
  expect(submitted.text).toBe('用这两个格子说明跳转条件')
  expect(submitted.documents).toMatchObject([
    { selection: [{ kind: 'course-instance', surfaceId: 'start', instanceId: 'first' }, { kind: 'course-surface', surfaceId: 'route' }] },
    { displayLabel: expect.stringContaining('一月!C8'), pinned: true },
    { displayLabel: expect.stringContaining('一月!D3'), pinned: true },
  ])
  expect(submitted.documents.every(value => value.writable.length === 1 && value.writable[0]!.kind === 'document')).toBe(true)
  expect(submitted.documents[1]?.selection).toBeUndefined()
})

it('removing the current automatic page drops dependent references while preserving the pin and canvas selection', async () => {
  const { api } = executionFixture([conversation('page-context', '当前页面')])
  const a1 = { kind: 'course-instance' as const, surfaceId: 'A', instanceId: 'A1' }
  const a2 = { kind: 'course-instance' as const, surfaceId: 'A', instanceId: 'A2' }
  workbenchSelection.setManual('page-project', { documentId: 'page-project', epoch: 'epoch', revision: 1, targets: [a1, a2], label: '所选内容块' })
  const clear = vi.fn(), release = workbenchSelection.registerSelectionClearer('page-project', clear)
  const capture = vi.fn(async () => [{ documentId: 'page-project', epoch: 'epoch', revision: 1, writable: [{ kind: 'document' as const }], selection: [a1, a2], glxSelection: { pageId: 'A', blockIds: ['A1', 'A2'] } }])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={capture} prepareSend={async () => true} />)
  await screen.findByRole('button', { name: /移除引用.*当前页面/ })
  const pins = screen.getAllByRole('button', { name: /固定 .*所选内容块/ })
  fireEvent.click(pins[0]!)
  await waitFor(() => expect(api.draft).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: /移除引用.*当前页面/ }))
  await waitFor(() => expect(screen.queryByRole('button', { name: /移除引用.*当前页面/ })).toBeNull())
  expect(screen.getAllByRole('button', { name: /移除引用.*所选内容块/ })).toHaveLength(1)
  expect(clear).not.toHaveBeenCalled()
  expect(workbenchSelection.getManual('page-project')?.targets).toEqual([a1, a2])
  await act(async () => workbenchSelection.setManual('unrelated-focus', null))
  expect(screen.getAllByRole('button', { name: /移除引用.*所选内容块/ })).toHaveLength(1)
  release(); workbenchSelection.setManual('page-project', null)
})

it('does not let a late older task record overwrite the newer task model and coalesces text-burst reads', async () => {
  const initial = conversation('a', '并发状态'); initial.runIndex.builtinRunIds = ['older']
  const { api, emit } = executionFixture([initial])
  const olderRead = deferred<ExecutionRunRecord | null>(), newerRead = deferred<ExecutionRunRecord | null>()
  vi.mocked(api.run).mockImplementation(id => id === 'older' ? olderRead.promise : newerRead.promise)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(api.run).toHaveBeenCalledWith('older'))
  await act(async () => { for (let index = 0; index < 15; index++) emit({ ...streamEvent(1, '过程'), runId: 'newer' }) })
  expect(vi.mocked(api.run).mock.calls.filter(call => call[0] === 'newer')).toHaveLength(1)
  const newer = { ...run('a'), runId: 'newer', createdAt: 20, version: 7, input: { ...run('a').input, selection: { ...run('a').input.selection, model: 'new-task-model' } } }
  await act(async () => newerRead.resolve(newer))
  expect(screen.getByText(/当前任务：new-task-model/)).toBeTruthy()
  await act(async () => olderRead.resolve({ ...run('a'), runId: 'older', createdAt: 10, version: 99 }))
  expect(screen.getByText(/当前任务：new-task-model/)).toBeTruthy()
})


const nativeSnapshot = (): import('../../src/shared/workbench/acp').AcpHostSnapshot => ({
  selectedAgentId: 'codex', phase: 'ready', agents: [{ id: 'codex', name: 'Codex', nativeInstalled: true, adapterInstalled: true,
    readiness: 'ready', documentationUrl: 'https://example.test/adapter', nativeLoginHint: 'codex login' }],
  configuration: [], authenticationMethods: [], pendingPermissions: [], segments: [], nativeDiskAccess: true,
})

it.each(['手写新稿', ''])('ACP shows blocking setup outside the menu, cancels only that install and keeps draft %j through retry', async finalDraft => {
  const { api, state } = executionFixture([conversation('a', '安装', '保留原稿')])
  const original = nativeSnapshot()
  original.agents.push({ ...original.agents[0]!, id: 'claude', name: 'Claude Code', adapterInstalled: false, readiness: 'adapter_missing' })
  const pending = deferred<void>(), retry = deferred<void>()
  let snapshot = original, attempts = 0
  let publish!: Parameters<NonNullable<ExecutionDesktopAPI['subscribeAcp']>>[0]
  api.subscribeAcp = listener => { publish = listener; return () => {} }
  const change = (next: typeof original) => {
    snapshot = next
    publish({ workspaceId: 'workspace', conversationId: 'a', snapshot })
  }
  api.acp = vi.fn(async input => {
    if (input.action === 'install') {
      change({ ...original, phase: 'installing', setup: { agentId: 'claude', action: 'install', status: 'running', detail: '正在安装适配器' } })
      if (++attempts === 1) await pending.promise
      else { await retry.promise; change({ ...original, selectedAgentId: 'claude', agents: original.agents.map(a => ({ ...a, adapterInstalled: true, readiness: 'ready' })) }) }
    }
    if (input.action === 'cancelSetup') {
      change({ ...original, setup: { ...snapshot.setup!, status: 'cancelled', detail: '安装已取消' } })
      pending.resolve()
    }
    return { snapshot, conversation: structuredClone(state.get('a')!) }
  })
  api.sendAcp = vi.fn()
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const trigger = await screen.findByRole('button', { name: '选择 Agent' })
  expect(screen.queryByRole('region', { name: 'Agent 安装与更新' })).toBeNull()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: '安装 Claude Code' }))
  expect(await screen.findByText('正在安装适配器')).toBeVisible()
  expect(screen.queryByRole('menu', { name: 'Agent 列表' })).toBeNull()
  act(() => change({ ...snapshot, setup: { ...snapshot.setup!, detail: '正在验证兼容性' } }))
  expect(screen.getByText('正在验证兼容性')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '取消安装' }))
  expect(await screen.findByText('安装已取消')).toBeVisible()
  expect(trigger).toHaveTextContent('Codex')
  expect(api.acp).toHaveBeenCalledWith({ action: 'cancelSetup', workspaceId: 'workspace', conversationId: 'a', agentId: 'claude' })
  const box = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(box, { target: { value: '手写新稿' } })
  fireEvent.click(screen.getByRole('button', { name: '重试安装' }))
  expect(await screen.findByRole('button', { name: '取消安装' })).toBeEnabled()
  expect(state.get('a')!.inputDraft).toBe('手写新稿')
  box.focus()
  if (!finalDraft) fireEvent.change(box, { target: { value: '' } })
  expect(box).toHaveValue(finalDraft)
  await act(async () => { retry.resolve(); await retry.promise })
  expect(trigger).toHaveTextContent('Claude Code')
  expect(screen.queryByRole('region', { name: 'Agent 安装与更新' })).toBeNull()
  expect(vi.mocked(api.acp).mock.calls.map(([input]) => input.action)).toEqual(['status', 'install', 'cancelSetup', 'install'])
  expect(box).toHaveFocus()
  expect(box).toHaveValue(finalDraft)
  fireEvent.blur(box)
  await waitFor(() => expect(state.get('a')!.inputDraft).toBe(finalDraft))
  expect(api.sendAcp).not.toHaveBeenCalled(); expect(api.send).not.toHaveBeenCalled()
})

it('ACP limits retry to the host repair target and leaves manual CLI updates and authentication outside setup', async () => {
  const { api, state } = executionFixture([conversation('a', '兼容性')])
  const original = nativeSnapshot()
  let snapshot: typeof original = { ...original, phase: 'error',
    setup: { agentId: 'codex', action: 'update', status: 'failed', detail: '网络连接失败，下载已停止' } }
  api.acp = vi.fn(async input => {
    if (input.action === 'install') snapshot = { ...original, phase: 'error',
      setup: { agentId: 'codex', action: 'manual', status: 'required', detail: '请通过原安装渠道升级 Codex' } }
    if (input.action === 'select') snapshot = { ...original, phase: 'error', error: '需要登录，请运行 codex login' }
    return { snapshot, conversation: structuredClone(state.get('a')!) }
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('网络连接失败，下载已停止')
  fireEvent.click(screen.getByRole('button', { name: '重试更新' }))
  expect(await screen.findByText('请通过原安装渠道升级 Codex')).toBeVisible()
  expect(screen.queryByRole('button', { name: '重试更新' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重新连接' }))
  expect(await screen.findByText('需要登录，请运行 codex login')).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Agent 安装与更新' })).toBeNull()
  expect(vi.mocked(api.acp).mock.calls.map(([input]) => input.action)).toEqual(['status', 'install', 'select'])
})

it('ACP shows one native mode, isolates the document grant and constrains it when read only', async () => {
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'ask')
  const { api, state } = executionFixture([conversation('a', '原生权限')])
  let snapshot = nativeSnapshot()
  snapshot.configuration = [
    { id: 'mode', name: 'Approval mode', category: 'mode', type: 'select', currentValue: 'agent',
      options: [{ value: 'read-only', name: 'Read only' }, { value: 'agent', name: 'Auto review' }] },
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'native-model',
      options: [{ value: 'native-model', name: 'Native model' }] },
    { id: 'reasoning_effort', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'high',
      options: [{ value: 'high', name: 'High' }] },
  ]
  api.acp = vi.fn(async input => {
    if (input.action === 'configure') snapshot = { ...snapshot, configuration: snapshot.configuration.map(control =>
      control.id === 'mode' && control.type === 'select' ? { ...control, currentValue: String(input.values.mode) } : control) }
    return { snapshot: structuredClone(snapshot), conversation: structuredClone(state.get('a')!) }
  })
  const settingsAPI = settingsFixture(true)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsAPI}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: '原生权限：Auto review' }))
  const menu = screen.getByRole('menu', { name: '权限模式' })
  const nativeModes = within(menu).getByRole('group', { name: '原生权限模式' })
  expect(within(nativeModes).getByRole('menuitemradio', { name: 'Auto review' })).toHaveAttribute('aria-checked', 'true')
  expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2)
  const boundary = within(menu).getByText('果铃代办范围 · 修改前询问')
  expect(boundary.closest('details')).not.toHaveAttribute('open')
  fireEvent.click(boundary)
  const access = within(menu).getByRole('combobox', { name: '允许果铃代办的操作' })
  expect(access).toHaveValue('ask')
  fireEvent.change(access, { target: { value: 'workspace' } })
  expect(localStorage.getItem('guoling.acp.tools.v1:codex:workspace')).toBe('workspace')
  expect(localStorage.getItem('guoling.execution.permission.v1:workspace')).toBe('ask')
  expect(api.acp).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'configure' }))
  fireEvent.click(screen.getByRole('button', { name: '原生权限：Auto review' }))
  const options = screen.getByRole('group', { name: '原生权限模式' })
  fireEvent.click(within(options).getByRole('menuitemradio', { name: 'Read only' }))
  await waitFor(() => expect(api.acp).toHaveBeenCalledWith({ action: 'configure', workspaceId: 'workspace', conversationId: 'a', values: { mode: 'read-only' } }))
  const updated = await screen.findByRole('button', { name: '原生权限：Read only' })
  await waitFor(() => expect(screen.queryByRole('menu', { name: '权限模式' })).toBeNull())
  fireEvent.click(updated)
  expect(within(screen.getByRole('group', { name: '原生权限模式' })).getByRole('menuitemradio', { name: 'Read only' })).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByText('当前模式下，果铃也只提供读取。')).toBeVisible()
  expect(screen.queryByRole('combobox', { name: '允许果铃代办的操作' })).toBeNull()
  expect(localStorage.getItem('guoling.execution.permission.v1:workspace')).toBe('ask')
  expect(settingsAPI.saveProfile).not.toHaveBeenCalled()
  expect(api.send).not.toHaveBeenCalled()
})

it('ACP lets the next draft send after a final state arrives before the send acknowledgement', async () => {
  const { api, state } = executionFixture([conversation('a', '原生接续', '修改标题')])
  const ack = deferred<void>()
  let publish!: Parameters<NonNullable<ExecutionDesktopAPI['subscribeAcp']>>[0]
  const identity = { workspaceId: 'workspace', conversationId: 'a' }
  api.subscribeAcp = listener => { publish = listener; return () => {} }
  api.acp = vi.fn(async () => ({ snapshot: nativeSnapshot(), conversation: structuredClone(state.get('a')!) }))
  api.sendAcp = vi.fn(async input => {
    const record = state.get('a')!
    const accepted = { ...record, inputDraft: '', revision: record.revision + 1, messages: [...record.messages,
      { messageId: input.submissionId, role: 'user' as const, text: input.text, createdAt: 3, attachmentIds: [] }] }
    state.set('a', accepted)
    const snapshot = { ...nativeSnapshot(), phase: 'prompting' as const }
    publish({ ...identity, snapshot })
    await ack.promise
    return { snapshot, conversation: accepted }
  })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const send = () => screen.getByRole('button', { name: '发送' })
  await waitFor(() => expect(send()).toBeEnabled())
  fireEvent.click(send())
  await waitFor(() => expect(api.sendAcp).toHaveBeenCalledOnce())
  expect(vi.mocked(api.sendAcp).mock.calls[0]![0].permission).toBe('workspace')
  await act(async () => { publish({ ...identity, snapshot: nativeSnapshot() }) })
  await act(async () => { ack.resolve() })
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '继续改正文' } })
  expect(send()).toBeEnabled()
  expect(api.sendAcp).toHaveBeenCalledOnce()
})

it('ACP confirms a lost ACK by its original identity while preserving a newer human draft and avoiding blur replay', async () => {
  const { api, state } = executionFixture([conversation('a', '原生接续', '改这份稿')])
  let snapshot = nativeSnapshot()
  api.acp = vi.fn(async () => ({ snapshot: structuredClone(snapshot), conversation: structuredClone(state.get('a')!) }))
  api.sendAcp = vi.fn(async input => {
    const current = state.get('a')!
    state.set('a', { ...current, inputDraft: '', revision: current.revision + 1, messages: [...current.messages,
      { messageId: input.submissionId, role: 'user', text: input.text, createdAt: 3, attachmentIds: [] }] })
    snapshot = { ...snapshot, phase: 'prompting' }
    throw new Error('desktop ACK transport failed')
  })
  const prepare = vi.fn(async () => true)
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={prepare} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '核对原提交' })).toBeEnabled())
  const submission = vi.mocked(api.sendAcp).mock.calls[0]![0]
  const writes = vi.mocked(api.draft).mock.calls.length
  fireEvent.blur(screen.getByRole('textbox', { name: '给果铃AI发消息' }))
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(api.draft).toHaveBeenCalledTimes(writes)
  expect(state.get('a')!.inputDraft).toBe('')
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '教师继续写的新稿' } })
  fireEvent.click(screen.getByRole('button', { name: '核对原提交' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '核对原提交' })).toBeNull())
  expect(api.acp).toHaveBeenCalledWith({ action: 'confirm', workspaceId: 'workspace', conversationId: 'a', submissionId: submission.submissionId })
  expect(api.sendAcp).toHaveBeenCalledTimes(1)
  expect(api.send).not.toHaveBeenCalled()
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('教师继续写的新稿')
})

it('ACP releases a confirmed unaccepted request without sending it or discarding the original input', async () => {
  const { api, state } = executionFixture([conversation('a', '原生未接收', '尚未接收的稿')])
  api.acp = vi.fn(async () => ({ snapshot: nativeSnapshot(), conversation: structuredClone(state.get('a')!) }))
  api.sendAcp = vi.fn(async () => { throw new Error('request failed before acceptance') })
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '核对原提交' })).toBeEnabled())
  expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '核对原提交' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '核对原提交' })).toBeNull())
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('尚未接收的稿')
  expect(api.sendAcp).toHaveBeenCalledTimes(1)
  expect(state.get('a')!.messages).toHaveLength(0)
  expect(screen.getByRole('button', { name: '发送' })).toBeEnabled()
})

it('ACP recovers only the unconfirmed identity after a renderer remount, even with builtin selected', async () => {
  const { api, state } = executionFixture([conversation('a', '重载后核对', '原请求')])
  let snapshot = nativeSnapshot()
  api.acp = vi.fn(async () => ({ snapshot: structuredClone(snapshot), conversation: structuredClone(state.get('a')!) }))
  api.sendAcp = vi.fn(async input => {
    const current = state.get('a')!
    state.set('a', { ...current, inputDraft: '', revision: current.revision + 1, messages: [
      { messageId: input.submissionId, role: 'user', text: input.text, createdAt: 3, attachmentIds: [] }] })
    throw new Error('lost ACK')
  })
  const view = () => <ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(false)} captureDocuments={async () => []} prepareSend={async () => true} />
  const first = render(view())
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '核对原提交' })).toBeEnabled())
  const id = vi.mocked(api.sendAcp).mock.calls[0]![0].submissionId
  first.unmount(); snapshot = { ...snapshot, selectedAgentId: 'builtin', phase: 'idle' }
  render(view())
  await waitFor(() => expect(screen.getByRole('button', { name: '核对原提交' })).toBeEnabled())
  expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '核对原提交' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '核对原提交' })).toBeNull())
  expect(api.acp).toHaveBeenCalledWith({ action: 'confirm', workspaceId: 'workspace', conversationId: 'a', submissionId: id })
  expect(api.sendAcp).toHaveBeenCalledTimes(1); expect(api.send).not.toHaveBeenCalled()
})

it.each(['once', 'default', 'canvas'])('selects the same frozen workflow from the picker or slash menu (%s)', async mode => {
  const preferred = mode === 'default'
  const item = { id: 'builtin:none', revision: 1, builtin: true, aliases: [], inputs: [], outputs: ['n1'], replaceBrief: true,
    plan: { name: '快速创作', brief: '', nodes: [{ id: 'n1', label: '网页', kind: 'html', needs: [], task: '制作网页',
      author: { mode: 'html', memory: 'work', action: 'create', observation: 'none' } }] } }
  vi.stubGlobal('desktopAPI', { workflowLibrary: { list: vi.fn(async () => [item]) }, skillCatalog: async () => ({ entries: [], warnings: [] }) })
  localStorage.setItem('guoling.execution.permission.v1:workspace', 'workspace')
  const { api } = executionFixture([conversation('a', '工作流选择', '/workflow')])
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settingsFixture(true)} captureDocuments={async () => []} prepareSend={async () => true} />)
  const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(input).toHaveValue('/workflow'))
  fireEvent.keyDown(input, { key: 'Enter' })
  const picker = await screen.findByRole('dialog', { name: '选择工作流' })
  expect(api.send).not.toHaveBeenCalled()
  fireEvent.click(within(picker).getByText('内置'))
  if (mode === 'canvas') {
    fireEvent.click(await within(picker).findByText('快速创作'))
    fireEvent.click(screen.getByText('画布编辑'))
    await waitFor(() => expect(screen.getByLabelText('流程名称')).toHaveValue('快速创作'))
    expect(input).toHaveValue('')
    fireEvent.change(screen.getByLabelText('共同要求'), { target: { value: '课堂投票' } })
    fireEvent.click(screen.getByText('运行流程'))
    fireEvent.click(screen.getByText('确认运行'))
  } else if (preferred) {
    fireEvent.click(await within(picker).findByText('快速创作'))
    fireEvent.click(screen.getByText('本次选用'))
    fireEvent.click(screen.getByLabelText('设为本会话默认'))
  } else {
    fireEvent.click(screen.getByLabelText('关闭流程库'))
    fireEvent.change(input, { target: { value: '/快速', selectionStart: 3 } })
    fireEvent.click(await screen.findByRole('option', { name: /快速创作/ }))
  }
  if (mode !== 'canvas') {
    fireEvent.change(input, { target: { value: '课堂投票' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
  }
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce())
  const first = vi.mocked(api.send).mock.calls[0][0]
  expect(first).toMatchObject({ orchestration: 'workflow', studioPlan: { libraryRef: { id: item.id, revision: 1 }, brief: '课堂投票' } })
  expect(first.studioPlan!.nodes[0].author?.observation).toBe('none')
  expect(first.studioPlan!.delivery?.nodes).toEqual(['n1'])
  fireEvent.click(await screen.findByText('查看流程'))
  await waitFor(() => expect(screen.getByLabelText('共同要求')).toHaveValue('课堂投票'))
  fireEvent.change(screen.getByLabelText('共同要求'), { target: { value: '修改副本' } })
  expect(first.studioPlan?.brief).toBe('课堂投票')
  fireEvent.click(screen.getByLabelText('关闭工作流画布'))
  if (mode === 'canvas') return
  await waitFor(() => expect(input).toHaveValue(''))
  fireEvent.change(input, { target: { value: preferred ? '另一份问卷' : '只讨论配色' } })
  fireEvent.click(screen.getByRole('button', { name: '加入队列' }))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
  const second = vi.mocked(api.send).mock.calls[1][0]
  if (preferred) expect(second.studioPlan?.brief).toBe('另一份问卷')
  else {
    expect(second.orchestration).toBeUndefined()
    expect(second.studioPlan).toBeUndefined()
  }
})
