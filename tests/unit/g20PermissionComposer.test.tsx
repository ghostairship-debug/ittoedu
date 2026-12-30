import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { pendingApproval } from '../../src/renderer/workbench/executionTimelineModel'
import type { ConversationRecord, WorkspaceRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionDesktopAPI, ExecutionSubmissionRecord } from '../../src/shared/workbench/executionDesktop'
import { emptyExecutionProjection, foldExecutionEvents, type ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import type { ExecutionSettingsView } from '../../src/shared/workbench/executionSettings'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { timelineSnapshot } from '../../src/shared/workbench/storyboardChat'

// S10-T07 / M07-T07 (Owner 2026-09-24): approval card for "修改前询问", "+" menu and "立即执行" on a queued message.
afterEach(() => { cleanup(); localStorage.clear(); officeFocus.setOpenFiles([], null) })
const workspace: WorkspaceRecord = { workspaceId: 'workspace', rootPath: 'C:/workspace', managed: false, authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }
const conversation: ConversationRecord = { conversationId: 'c1', workspaceId: 'workspace', title: '权限会话', messages: [], attachmentIds: [],
  runIndex: { builtinRunIds: ['run'], externalRunIds: [], externalPortIds: [] }, inputDraft: '', inputAttachments: [], frozenContextRefs: [], revision: 1, createdAt: 1, updatedAt: 1 }
const base = { conversationId: 'c1', taskId: 'task', runId: 'run', time: 1, source: 'builtin' as const }
const approvalEvents: ExecutionEvent[] = [
  { ...base, eventId: 'e1', itemId: 'run-state', sequence: 1, type: 'run.state', update: 'snapshot', data: { status: 'waiting', label: '等待你批准修改' } },
  { ...base, eventId: 'e2', itemId: 'request:0', sequence: 2, type: 'tool', update: 'append', data: { toolName: 'text.replace', label: '修改正文', status: 'approval',
    approval: { summary: '修改正文', documents: ['教案.md'], reason: 'ask', preview: '原文：旧句子\n改为：新句子' } } },
]
const settingsAPI = (): ExecutionSettingsAPI => ({
  read: vi.fn(async (): Promise<ExecutionSettingsView> => ({ secureStorageAvailable: true,
    connections: [{ connection: { id: 'connection', revision: 1, provider: 'fixture-provider', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'account',
      auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'metered' }, capabilities: { tools: 'supported', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }, hasCredential: true, revoked: false }],
    profile: { revision: 1, updatedAt: '2026-09-24T00:00:00.000Z', roles: { conversation: { connectionId: 'connection', model: 'fixture-model' }, vision: null, imageGenerate: null, imageEdit: null } } })),
  knownModels: vi.fn(async () => []),
  probeCapabilities: vi.fn(async () => { throw new Error('unused') }), saveConnection: vi.fn(async () => { throw new Error('unused') }),
  saveProfile: vi.fn(async () => { throw new Error('unused') }), revokeConnection: vi.fn(async () => {}),
  setModelFavorite: vi.fn(async () => []),
  discoverModels: vi.fn(async () => ({ connectionId: 'c', connectionRevision: 1, models: [], capabilitiesVerified: false as const, source: 'live' as const, checkedAt: '2026-09-25T00:00:00.000Z' })),
  startOAuthLogin: vi.fn(async () => ({ loginId: 'l', status: 'pending' as const })), oauthLoginStatus: vi.fn(async () => ({ loginId: 'l', status: 'pending' as const })),
  cancelOAuthLogin: vi.fn(async () => {}),
})
function api(timeline: ExecutionEvent[], extra: Partial<ExecutionDesktopAPI> = {}) {
  const value: ExecutionDesktopAPI = {
    workspace: vi.fn(async () => ({ workspace, conversations: [structuredClone(conversation)] })), conversations: vi.fn(async () => [structuredClone(conversation)]),
    createConversation: vi.fn(async () => structuredClone(conversation)), conversation: vi.fn(async () => structuredClone(conversation)),
    draft: vi.fn(async input => ({ ...structuredClone(conversation), inputDraft: input.text, revision: input.expectedRevision + 1 })),
    renameConversation: vi.fn(async () => structuredClone(conversation)), deleteConversation: vi.fn(async () => {}),
    send: vi.fn(async () => { throw new Error('unused') }), submission: vi.fn(async () => null), submissions: vi.fn(async () => []),
    deleteSubmission: vi.fn(async () => { throw new Error('unused') }), pauseQueue: vi.fn(async () => {}), resumeQueue: vi.fn(async () => {}),
    run: vi.fn(async () => null), stop: vi.fn(async () => null),
    events: vi.fn(async (_id, after = 0) => ({ events: [], cursor: after, hasMore: false })), searchEvents: vi.fn(async () => ({ hits: [], cursor: 0, hasMore: false })),
    timeline: vi.fn(async id => foldExecutionEvents(emptyExecutionProjection(id), timeline)), blob: vi.fn(async () => ''), edits: vi.fn(async () => []),
    subscribe: vi.fn(() => () => {}), subscribeEdits: vi.fn(() => () => {}), ...extra,
  }
  return value
}

for (const permission of ['full', 'read-only'] as const) it(`sends with ${permission === 'full' ? 'the full default' : 'the user saved read-only choice'}`, async () => {
  if (permission === 'read-only') localStorage.setItem('guoling.execution.permission.v1:workspace', permission)
  const send = vi.fn<ExecutionDesktopAPI['send']>(async input => ({ conversation: structuredClone(conversation), submission: {
    submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId, state: 'queued', mode: 'queue',
    text: input.text, documents: [], attachments: [], permission: input.permission,
    model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'account', billing: 'metered' }, createdAt: 1, updatedAt: 1,
  } }))
  render(<ExecutionAssistant root="C:/workspace" api={api([], { send })} settingsAPI={settingsAPI()}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '添加' })).toBeEnabled())
  expect(await screen.findByRole('button', { name: `权限：${permission === 'full' ? '完全访问' : '只读'}` })).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '修改当前作品的实验说明' } })
  await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ permission })))
})

it('S10-T07 shows the pending modification as an approval card and sends the chosen decision', async () => {
  expect(pendingApproval(foldExecutionEvents(emptyExecutionProjection('c1'), approvalEvents))).toMatchObject({ runId: 'run', callId: 'request:0' })
  const approve = vi.fn<NonNullable<ExecutionDesktopAPI['approve']>>(async () => ({ runId: 'run' }) as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['approve']>>>)
  render(<ExecutionAssistant root="C:/workspace" api={api(approvalEvents, { approve })} settingsAPI={settingsAPI()} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const card = await screen.findByRole('region', { name: '修改请求' })
  expect(card).toHaveTextContent('本次任务权限为“修改前询问”')
  expect(card).toHaveTextContent('修改正文 · 教案.md')
  expect(within(card).getByLabelText('修改内容')).toHaveTextContent('原文：旧句子')
  expect(within(card).getByLabelText('修改内容')).toHaveTextContent('改为：新句子')
  expect(within(within(card).getByRole('group', { name: '是否允许' })).getAllByRole('button').map(button => button.textContent)).toEqual(['允许', '本任务都允许', '拒绝'])
  fireEvent.click(within(card).getByRole('button', { name: '本任务都允许' }))
  await waitFor(() => expect(approve).toHaveBeenCalledWith({ runId: 'run', callId: 'request:0', decision: 'allow-all' }))
  await screen.findByText('已提交决定，任务继续中…')
})

it('submits a delegated approval to its original child and labels allow-all with that child scope', async () => {
  const timeline: ExecutionEvent[] = [
    { ...approvalEvents[0]!, data: { status: 'running', phase: 'tool' } },
    { ...approvalEvents[1]!, itemId: 'delegation:child:child-edit', data: { ...approvalEvents[1]!.data,
      delegationRef: { runId: 'child', callId: 'child-edit', parentRunId: 'run', jobId: 'child-job' } } },
  ]
  const approve = vi.fn<NonNullable<ExecutionDesktopAPI['approve']>>(async () => ({ runId: 'child' }) as Awaited<ReturnType<NonNullable<ExecutionDesktopAPI['approve']>>>)
  render(<ExecutionAssistant root="C:/workspace" api={api(timeline, { approve })} settingsAPI={settingsAPI()} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const card = await screen.findByRole('region', { name: '修改请求' })
  expect(card).toHaveTextContent('子任务请求修改')
  expect(card).toHaveTextContent('你的决定只作用于这个子任务')
  fireEvent.click(within(card).getByRole('button', { name: '本子任务都允许' }))
  await waitFor(() => expect(approve).toHaveBeenCalledWith({ runId: 'child', callId: 'child-edit', decision: 'allow-all' }))
})

it('M07-T07 "+" offers attachments and references; referencing a missing selection keeps the draft and explains why', async () => {
  const captureDocuments = vi.fn(async () => [{ documentId: 'doc', epoch: 'e', revision: 1, writable: [{ kind: 'document' as const }] }])
  render(<ExecutionAssistant root="C:/workspace" api={api([])} settingsAPI={settingsAPI()} captureDocuments={captureDocuments} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '添加' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '添加' }))
  const menu = screen.getByRole('menu', { name: '添加内容' })
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['添加附件（图片或文档）', '引用工作空间文件', '引用当前文档', '引用当前选区'])
  fireEvent.click(within(menu).getByRole('menuitem', { name: '引用当前选区' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('当前没有有效选区')
  fireEvent.click(screen.getByRole('button', { name: '添加' }))
  fireEvent.click(within(screen.getByRole('menu', { name: '添加内容' })).getByRole('menuitem', { name: '引用当前文档' }))
  const chips = await screen.findByLabelText('本条消息的引用')
  expect(within(chips).getByRole('button', { name: '移除引用 已绑定文档 文档' })).toBeInTheDocument()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('menu', { name: '添加内容' })).toBeNull()
})

it('switches and creates conversations on the canvas without leaving the editor or replacing an unsent draft', async () => {
  const second = { ...conversation, conversationId: 'c2', title: '海报配色', inputDraft: '青绿' }
  const records = new Map([[conversation.conversationId, conversation], [second.conversationId, second]])
  const desktop = api([], {
    workspace: async () => ({ workspace, conversations: [...records.values()] }),
    conversation: async (_, id) => records.get(id) ?? null,
    draft: async ({ conversationId, text, expectedRevision }) => {
      const saved = { ...records.get(conversationId)!, inputDraft: text, revision: expectedRevision + 1 }
      records.set(conversationId, saved)
      return saved
    },
    createConversation: async () => ({ ...conversation, conversationId: 'c3', title: '新会话' }),
  })
  const surface: WorkbenchSurface = {
    mode: 'studio', hasDocument: false, section: 'design', studioTabs: ['design'], studioHost: null,
    studioReference: { current: null }, mountStudio: vi.fn(), openStudio: vi.fn(), closeStudio: vi.fn(),
    showChat: vi.fn(), showDocument: vi.fn(), expand: vi.fn(), expanded: false, setExpanded: vi.fn(), welcomeActions: null,
  }
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root="C:/workspace" api={desktop} settingsAPI={settingsAPI()} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />
  </WorkbenchSurfaceContext.Provider>)
  const side = within(screen.getByRole('complementary', { name: '会话列表' }))
  const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(side.getByRole('button', { name: '海报配色' })).toBeEnabled())
  fireEvent.change(input(), { target: { value: '这是第一条会话的草稿' } })
  input().setSelectionRange(2, 5, 'backward')
  fireEvent.click(side.getByRole('button', { name: '海报配色' }))
  await waitFor(() => expect(input()).toHaveValue('青绿'))
  expect(input()).toHaveFocus()
  expect(input().selectionStart).toBe(2)
  expect(surface.expand).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '切换会话 · 海报配色' }))
  const picker = within(screen.getByRole('dialog', { name: '切换会话' }))
  fireEvent.change(picker.getByRole('textbox', { name: '筛选会话' }), { target: { value: '权限' } })
  expect(picker.queryByRole('button', { name: '海报配色' })).toBeNull()
  expect(side.getByRole('button', { name: '海报配色' })).toHaveAttribute('aria-current', 'page')
  fireEvent.click(picker.getByRole('button', { name: '权限会话' }))
  await waitFor(() => expect(input()).toHaveValue('这是第一条会话的草稿'))
  expect(input()).toHaveFocus()
  expect(input()).toMatchObject({ selectionStart: 2, selectionEnd: 5, selectionDirection: 'backward' })
  expect(screen.queryByRole('dialog', { name: '切换会话' })).toBeNull()
  fireEvent.click(side.getByRole('button', { name: '新建会话' }))
  await screen.findByRole('button', { name: '切换会话 · 新会话' })
  expect(input()).toHaveFocus()
  expect(input()).toHaveValue('')
  expect(surface.showChat).not.toHaveBeenCalled()
  expect(desktop.send).not.toHaveBeenCalled()
})

it('changes settings and inspects a Studio selection from the collapsed composer without opening history or sending', async () => {
  const desktop = api([])
  const snapshot = '【设计图层 · 选区快照】\n主标题 {"x":10,"fontSize":18}'
  const surface: WorkbenchSurface = {
    mode: 'studio', hasDocument: false, section: 'design', studioTabs: ['design'], studioHost: null,
    studioReference: { current: () => snapshot }, mountStudio: vi.fn(), openStudio: vi.fn(), closeStudio: vi.fn(),
    showChat: vi.fn(), showDocument: vi.fn(), expand: vi.fn(), expanded: false, setExpanded: vi.fn(), welcomeActions: null,
    assistantDock: 'bottom', setAssistantDock: vi.fn(),
  }
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root="C:/workspace" api={desktop} settingsAPI={settingsAPI()} captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />
  </WorkbenchSurfaceContext.Provider>)
  const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
  fireEvent.change(input, { target: { value: '保留草稿' } })
  const configure = screen.getByRole('button', { name: '配置' })
  fireEvent.click(configure)
  const panel = screen.getByRole('dialog', { name: '助手配置' })
  expect(within(panel).getByRole('button', { name: '切换模型' })).toHaveTextContent('fixture-model')
  fireEvent.click(within(panel).getByRole('button', { name: '权限：完全访问' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: /^只读/ }))
  fireEvent.click(configure)
  expect(within(panel).getByRole('button', { name: '权限：只读' })).toBeVisible()
  fireEvent.click(within(panel).getByRole('button', { name: /对话位置/ }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: '右侧固定' }))
  expect(surface.setAssistantDock).toHaveBeenCalledWith('right')
  fireEvent.click(screen.getByRole('button', { name: '添加' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '引用当前选区' }))
  expect(input).toHaveValue('保留草稿')
  fireEvent.change(input, { target: { value: '改一下标题' } })
  fireEvent.blur(input)
  await waitFor(() => expect(desktop.draft).toHaveBeenCalledWith(expect.objectContaining({ text: '改一下标题\n\n' + snapshot })))
  fireEvent.click(screen.getByRole('button', { name: /查看引用与附件 · 主标题 · 共 1 项/ }))
  fireEvent.click(within(screen.getByRole('dialog', { name: '引用与附件' })).getByText('主标题'))
  expect(screen.getByText(/"fontSize":18/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '移除选区快照 主标题' }))
  expect(input).toHaveValue('改一下标题')
  expect(surface.expand).not.toHaveBeenCalled()
  expect(desktop.send).not.toHaveBeenCalled()
})

async function storyboardComposer() {
  const board = { version: 'board-17', data: '画幅 16:9，镜头 1 远景，镜头 2 近景' }
  const edit = vi.fn(), review = vi.fn(), selectionEdit = vi.fn()
  const surface: WorkbenchSurface = {
    mode: 'studio', hasDocument: false, section: 'storyboard', studioTabs: ['storyboard'], studioHost: null,
    timeline: { ...board, snapshot: () => timelineSnapshot(board), edit, review },
    studioReference: { current: () => '【当前镜头 · 选区快照】\n镜头 1 {"caption":"远景"}' }, studioEdit: { current: selectionEdit },
    mountStudio: vi.fn(), openStudio: vi.fn(), closeStudio: vi.fn(), showChat: vi.fn(), showDocument: vi.fn(),
    expand: vi.fn(), expanded: true, setExpanded: vi.fn(), welcomeActions: null,
  }
  const settings = settingsAPI()
  const selection = { connection: (await settings.read()).connections[0]!.connection, model: 'fixture-model' }
  const proposal = { intent: { order: [2, 1] } }
  const send = vi.fn<ExecutionDesktopAPI['send']>(async input => ({
    conversation: structuredClone(conversation),
    submission: {
      submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId,
      state: 'accepted', mode: 'queue', runId: 'run', text: input.text, documents: [], attachments: [],
      model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'account', billing: 'metered' }, createdAt: 1, updatedAt: 1,
    },
    run: {
      schemaVersion: 1, runId: 'run', version: 1, status: 'completed', createdAt: 1, updatedAt: 1, initialMessageCount: 0,
      messages: [{ role: 'assistant', content: JSON.stringify(proposal) }],
      input: { conversationId: input.conversationId, taskId: input.submissionId, instruction: input.text, selection, documents: [], fileContext: input.fileContext },
      requests: [{ requestId: 'r1', state: 'completed' }],
      tools: [], storyboardSuggestionIndex: input.fileContext?.storyboard ? 0 : undefined,
    },
  }))
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root="C:/workspace" api={api([], { send })} settingsAPI={settings}
      captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />
  </WorkbenchSurfaceContext.Provider>)
  const omit = await screen.findByRole('button', { name: '本次不引用分镜' })
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
  return { board, proposal, edit, review, selectionEdit, send, input, omit }
}

it('freezes the active storyboard in ordinary chat and previews the returned suggestion without another send', async () => {
  const { board, proposal, review, selectionEdit, send, input } = await storyboardComposer()
  const text = '把近景放在最前面'
  fireEvent.change(input, { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  const preview = await screen.findByRole('button', { name: '预览分镜修改' })
  expect(send.mock.calls[0]![0]).toMatchObject({ text, fileContext: { storyboard: board } })
  expect(review).not.toHaveBeenCalled()
  fireEvent.click(preview)
  expect(review).toHaveBeenCalledWith(board.version, JSON.stringify(proposal))
  expect(selectionEdit).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledOnce()
})

it('omits the storyboard for one send and restores it for the next message in the same conversation', async () => {
  const { board, send, input, omit } = await storyboardComposer()
  fireEvent.change(input, { target: { value: '给我讲讲景别' } })
  fireEvent.click(omit)
  expect(screen.queryByRole('button', { name: '本次不引用分镜' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0]![0].fileContext?.storyboard).toBeUndefined()
  expect(send.mock.calls[0]![0].text).toBe('给我讲讲景别')
  await waitFor(() => expect(input).toHaveValue(''))
  fireEvent.change(input, { target: { value: '调换两个镜头' } })
  const submit = screen.getByRole('button', { name: '发送' })
  await waitFor(() => expect(submit).toBeEnabled())
  fireEvent.click(submit)
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(send.mock.calls[1]![0].fileContext?.storyboard).toEqual(board)
})

it('does not reattach the current storyboard after the user removes a pinned snapshot', async () => {
  const { board, send, input } = await storyboardComposer()
  fireEvent.change(input, { target: { value: '聊聊构图\n\n' + timelineSnapshot(board) } })
  fireEvent.click(screen.getByRole('button', { name: /查看引用与附件/ }))
  fireEvent.click(screen.getByRole('button', { name: '移除分镜快照 整条分镜' }))
  expect(screen.queryByRole('button', { name: '本次不引用分镜' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0]![0].fileContext?.storyboard).toBeUndefined()
})

it.each(['current', 'stale'])('never routes the pencil for a %s storyboard snapshot to the selected shot', async state => {
  const { board, edit, selectionEdit, send, input } = await storyboardComposer()
  const instruction = '整条改为竖屏'
  const snapshot = timelineSnapshot(state === 'current' ? board : { ...board, version: 'board-16' })
  fireEvent.change(input, { target: { value: instruction + '\n\n' + snapshot } })
  fireEvent.click(screen.getByRole('button', { name: '预览当前选区修改' }))
  if (state === 'current') expect(edit).toHaveBeenCalledWith(instruction)
  else {
    expect(edit).not.toHaveBeenCalled()
    expect(screen.getByText(/分镜已变化/)).toBeVisible()
  }
  expect(input).toHaveValue(instruction)
  expect(selectionEdit).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('identifies the referenced document when two workspaces have the same filename', async () => {
  const files = ['南岸', '北岸'].map(documentId => ({
    documentId, path: 'C:/' + documentId + '/观察单.txt', name: '观察单.txt', format: 'text',
  }))
  officeFocus.setOpenFiles(files, files[0]!.path)
  const captureDocuments = vi.fn(async () => [{ documentId: '南岸', epoch: 'e', revision: 1, writable: [{ kind: 'document' as const }] }])
  const surface: WorkbenchSurface = {
    mode: 'studio', hasDocument: true, section: 'design', studioTabs: ['design'], studioHost: null,
    studioReference: { current: null }, mountStudio: vi.fn(), openStudio: vi.fn(), closeStudio: vi.fn(),
    showChat: vi.fn(), showDocument: vi.fn(), expand: vi.fn(), expanded: true, setExpanded: vi.fn(), welcomeActions: null,
  }
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root="C:/北岸" api={api([])} settingsAPI={settingsAPI()} captureDocuments={captureDocuments} prepareSend={vi.fn(async () => true)} />
  </WorkbenchSurfaceContext.Provider>)
  const summary = await screen.findByRole('button', { name: /查看引用与附件/ })
  expect(summary).toHaveTextContent('南岸 / 观察单.txt')
  fireEvent.click(summary)
  const references = screen.getByLabelText('本条消息的引用')
  expect(within(references).getByTitle(files[0]!.path)).toHaveTextContent('南岸 / 观察单.txt')
  expect(references).not.toHaveTextContent('北岸')
})

it('shows the HTML target, scope and pin above the input before opening attachment details', async () => {
  const name = '定语从句·初中英语互动课件.html', path = 'C:/workspace/' + name
  officeFocus.setOpenFiles([{ documentId: 'lesson', name, path, format: 'html' }], path)
  let title = '标题：先行词'
  const captureDocuments = vi.fn(async () => [{
    documentId: 'lesson', epoch: 'e', revision: 1, writable: [{ kind: 'document' as const }],
    htmlFocus: {
      page: { index: 1, count: 10, title: '知识讲解' },
      element: { label: title, location: title + '{"selector":"#private-target"}' },
    },
  }])
  const surface: WorkbenchSurface = {
    mode: 'studio', hasDocument: true, section: 'design', studioTabs: ['design'], studioHost: null,
    studioReference: { current: null }, mountStudio: vi.fn(), openStudio: vi.fn(), closeStudio: vi.fn(),
    showChat: vi.fn(), showDocument: vi.fn(), expand: vi.fn(), expanded: false, setExpanded: vi.fn(), welcomeActions: null,
  }
  render(<WorkbenchSurfaceContext.Provider value={surface}>
    <ExecutionAssistant root="C:/workspace" api={api([])} settingsAPI={settingsAPI()} captureDocuments={captureDocuments} prepareSend={vi.fn(async () => true)} />
  </WorkbenchSurfaceContext.Provider>)
  const strip = await screen.findByRole('group', { name: '引用与附件' })
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  expect(strip.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(input.closest('.execution-assistant__input-row')).not.toContainElement(strip)
  expect(strip).toHaveTextContent('跟随')
  expect(strip).not.toHaveTextContent(/\.html|#private-target/)
  expect(input).toHaveValue('')
  const scope = await within(strip).findByLabelText(/切换引用范围：.*第 2 页 · 标题：先行词/)
  expect(within(strip).getByTitle(path)).toHaveTextContent('定语从句…互动课件')
  expect(screen.queryByRole('button', { name: /修改本页|只改文字/ })).toBeNull()
  expect(within(strip).getByRole('button', { name: /^固定 / })).toHaveTextContent('固定')
  fireEvent.click(scope)
  fireEvent.click(within(strip).getByRole('button', { name: '当前页' }))
  expect(await within(strip).findByLabelText(/切换引用范围：.*第 2 页 · 知识讲解/)).toBeVisible()
  expect(screen.queryByRole('button', { name: '修改本页' })).toBeNull()
  fireEvent.change(input, { target: { value: '改一下' } })
  await act(async () => workbenchSelection.glxFocusChanged())
  expect(within(strip).getByLabelText(/切换引用范围：.*第 2 页 · 知识讲解/)).toBeVisible()
  expect(strip).toHaveTextContent('跟随')
  title = '标题：下一处'
  await act(async () => workbenchSelection.glxFocusChanged())
  fireEvent.click(await within(strip).findByLabelText(/切换引用范围：.*下一处/))
  fireEvent.click(within(strip).getByRole('button', { name: '当前页' }))
  fireEvent.click(within(strip).getByRole('button', { name: /^固定 / }))
  expect(within(strip).getByRole('button', { name: /^取消固定 / })).toHaveTextContent('已固定')
  fireEvent.click(within(strip).getByRole('button', { name: /^取消固定 / }))
  expect(await within(strip).findByLabelText(/切换引用范围：.*第 2 页 · 标题：下一处/)).toBeVisible()
  expect(surface.expand).not.toHaveBeenCalled()
})

it.each([
  { action: 'click', path: 'C:/workspace/index.html', text: '把标题换成一张图片' },
  { action: 'enter', path: 'C:/workspace/index.html', text: '这个标题怎么样？' },
  { action: 'click', path: 'C:/workspace-other/index.html', text: '把标题改为蓝色' },
])('keeps one normal send with the selected text and page scope · $action · $path', async ({ action, path, text }) => {
  officeFocus.setOpenFiles([{ documentId: 'lesson', path, format: 'html' }], path)
  const target = { kind: 'html-author-field' as const, authorKey: 'title', field: 'text' as const,
    record: { kind: 'text' as const, binding: { kind: 'dom' as const, baseline: '海风小站', textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'h1', index: 0 }] }, overrides: {} } }
  const captureDocuments = vi.fn(async () => [{
    documentId: 'lesson', epoch: 'e', revision: 1, writable: [{ kind: 'document' as const }], selection: [target],
    htmlFocus: { element: { label: '标题', location: 'h1' } },
  }])
  const send = vi.fn<ExecutionDesktopAPI['send']>(async input => ({ conversation: structuredClone(conversation), submission: {
    submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId,
    state: 'accepted', mode: 'queue', runId: 'run', text: input.text, documents: input.documents, attachments: [],
    model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'account', billing: 'metered' }, createdAt: 1, updatedAt: 1,
  } }))
  render(<ExecutionAssistant root="C:/workspace" api={api([], { send })} settingsAPI={settingsAPI()}
    captureDocuments={captureDocuments} prepareSend={vi.fn(async () => true)} />)
  const input = await screen.findByRole('textbox', { name: '给果铃AI发消息' })
  await screen.findByLabelText(/切换引用范围：.*标题/)
  fireEvent.change(input, { target: { value: text } })
  const submit = screen.getByRole('button', { name: '发送' })
  await waitFor(() => expect(submit).toBeEnabled())
  expect(screen.queryByRole('button', { name: /修改本页|只改文字/ })).toBeNull()
  if (action === 'enter') fireEvent.keyDown(input, { key: 'Enter' })
  else fireEvent.click(submit)
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  const request = send.mock.calls[0]![0]
  expect(request.text).toBe(text)
  expect(request.documents).toMatchObject([{ documentId: 'lesson', selection: [target], writable: [{ kind: 'document' }, target] }])
  expect(request.editPageId).toBeUndefined()
  expect(request.directOutput).toBeUndefined()
  expect(request.contentOutput).toBeUndefined()
})

it('switches the scope of a long PPT filename and pins the chosen page across navigation', async () => {
  const name = '年终经营复盘培训材料及项目阶段验收数据汇总最终演示文稿.pptx'
  const path = `C:/workspace/${name}`
  officeFocus.setOpenFiles([{ path, name, format: 'pptx' }], path)
  officeFocus.updateLocation(path, { page: 5, shapeIds: ['7'] })
  render(<ExecutionAssistant root="C:/workspace" api={api([])} settingsAPI={settingsAPI()}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '添加' })).toBeEnabled())
  const references = screen.getByLabelText('本条消息的文件引用')
  const trigger = within(references).getByLabelText(`切换引用范围：${name}，第 6 页 · 1 个对象`)
  expect(trigger).toHaveTextContent('第 6 页 · 对象 7')
  fireEvent.click(trigger)
  const picker = within(references).getByLabelText('引用范围')
  expect(picker).toHaveTextContent(path)
  expect(picker).toHaveTextContent('对象 ID 7')
  fireEvent.click(within(picker).getByRole('button', { name: /^当前页$/ }))
  expect(references).toHaveTextContent('跟随')
  fireEvent.click(within(references).getByRole('button', { name: /^固定 / }))
  act(() => officeFocus.updateLocation(path, { page: 8, shapeIds: [] }))
  expect(within(references).getByLabelText(`切换引用范围：${name}，第 9 页`)).toBeInTheDocument()
  const pinned = within(references).getByLabelText(`切换引用范围：${name}，第 6 页`)
  fireEvent.click(pinned)
  const pinnedPicker = within(pinned.closest('details')!).getByLabelText('引用范围')
  expect(within(pinnedPicker).getByRole('button', { name: /^当前对象$/ })).toBeDisabled()
  fireEvent.click(within(pinnedPicker).getByRole('button', { name: /^整个文档$/ }))
  expect(within(references).getByLabelText(`切换引用范围：${name}，整个文档`)).toBeInTheDocument()
  expect(within(references).queryByLabelText(`切换引用范围：${name}，第 6 页`)).toBeNull()
})

it('sends a fixed GLX object with the active Office page and freezes both during preparation', async () => {
  const path = 'C:/workspace/讲义.pptx'
  let showGlx = true
  const object = { kind: 'course-instance' as const, surfaceId: 'A', instanceId: 'one' }
  const captureDocuments = async () => showGlx ? [{
    documentId: 'glx', epoch: 'e', revision: 1, selection: [object], writable: [{ kind: 'document' as const }],
  }] : []
  const prepareSend = vi.fn(async () => {
    officeFocus.updateLocation(path, { page: 8 })
    return true
  })
  const send = vi.fn<ExecutionDesktopAPI['send']>(async input => ({
    conversation: structuredClone(conversation), submission: {
      submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId,
      state: 'queued', mode: 'queue', text: input.text, documents: input.documents, attachments: [],
      model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'account', billing: 'metered' }, createdAt: 1, updatedAt: 1,
    },
  }))
  render(<ExecutionAssistant root="C:/workspace" api={api([], { send })} settingsAPI={settingsAPI()}
    captureDocuments={captureDocuments} prepareSend={prepareSend} />)
  fireEvent.click(await screen.findByRole('button', { name: /^固定 .*所选内容块$/ }))
  showGlx = false
  act(() => {
    officeFocus.setOpenFiles([{ path, name: '讲义.pptx', format: 'pptx' }], path)
    officeFocus.updateLocation(path, { page: 2 })
  })
  await waitFor(() => expect(screen.queryByRole('button', { name: /移除引用.*当前页面/ })).toBeNull())
  expect(screen.getByRole('button', { name: /^取消固定 .*所选内容块$/ })).toBeInTheDocument()
  expect(screen.getByLabelText('切换引用范围：讲义.pptx，第 3 页')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '参考这两个位置' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  const input = send.mock.calls[0]![0]
  expect(input.documents).toEqual([expect.objectContaining({ pinned: true, selection: [object] })])
  expect(input.fileContext?.references).toEqual([expect.objectContaining({ path, scope: 'page', focus: { page: 2 } })])
})

const queued: ExecutionSubmissionRecord = { submissionId: '11111111-1111-4111-8111-111111111111', workspaceId: 'workspace', conversationId: 'c1', state: 'queued', mode: 'queue',
  text: '排队的修改', documents: [], attachments: [], permission: 'ask', model: { provider: 'fixture-provider', model: 'fixture-model', accountId: 'account', billing: 'metered' }, createdAt: 1, updatedAt: 1, position: 1 }

it('names each pinned source from the queued submission without labeling automatic context', async () => {
  const pending: ExecutionSubmissionRecord = { ...queued,
    documents: [
      { documentId: 'a', epoch: 'one', revision: 0, writable: [], pinned: true, displayLabel: '所选文字',
        selection: [{ kind: 'markdown-range', from: 11, to: 17 }] },
      { documentId: 'b', epoch: 'two', revision: 0, writable: [], pinned: false, displayLabel: '文档' },
    ],
    fileContext: {
      openFiles: [
        { path: 'C:\\workspace\\甲组\\观测.md', documentId: 'a', format: 'markdown', active: false },
        { path: 'C:\\workspace\\乙组\\观测.md', documentId: 'b', format: 'markdown', active: true },
      ],
      references: [{ path: 'C:/workspace/材料/统计.xlsx', scope: 'range', focus: { sheet: '记录', range: 'B3' }, pinned: true }],
    },
  }
  render(<ExecutionAssistant root="C:/workspace" api={api([], { submissions: async () => [pending] })} settingsAPI={settingsAPI()}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const card = await screen.findByRole('article', { name: '待处理消息' })
  expect(card).toHaveTextContent('甲组 / 观测.md · 所选文字')
  expect(card).toHaveTextContent('材料 / 统计.xlsx · 记录!B3')
  expect(card).not.toHaveTextContent(/乙组|workspace/)
  expect(within(card).getByRole('button', { name: '删除排队消息' })).toBeEnabled()
})

it('updates the remaining queue position after removal while keeping the next draft', async () => {
  const next = { ...queued, submissionId: '22222222-2222-4222-8222-222222222222', position: 2, text: '剩余任务' }
  let waiting = [queued, next]
  const service = api([], {
    submissions: async () => waiting,
    deleteSubmission: async ({ submissionId }) => {
      expect(submissionId).toBe(queued.submissionId)
      waiting = [{ ...next, position: 1 }]
      return { ...queued, state: 'cancelled' }
    },
  })
  render(<ExecutionAssistant root="C:/workspace" api={service} settingsAPI={settingsAPI()}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  await screen.findByText('排队中 · 第 2 条')
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(input, { target: { value: '接下来的草稿' } })
  const first = screen.getByText(queued.text).closest('article')!
  fireEvent.click(within(first).getByRole('button', { name: '删除排队消息' }))
  await waitFor(() => expect(screen.getByRole('article', { name: '待处理消息' })).toHaveTextContent('排队中 · 第 1 条'))
  expect(screen.getByText(next.text)).toBeVisible()
  expect(input).toHaveValue('接下来的草稿')
  expect(service.send).not.toHaveBeenCalled()
})

it('withdraws the original page for this message only, then follows the open page again', async () => {
  const path = 'C:/workspace/讲义.pptx'
  officeFocus.setOpenFiles([{ path, name: '讲义.pptx', format: 'pptx' }], path)
  officeFocus.updateLocation(path, { page: 6 })
  const pending: ExecutionSubmissionRecord = { ...queued, fileContext: {
    openFiles: [], references: [{ path, scope: 'page', focus: { page: 2 }, pinned: false }],
  } }
  const send = vi.fn<ExecutionDesktopAPI['send']>(async input => ({
    conversation: structuredClone(conversation), submission: { ...queued, submissionId: input.submissionId },
  }))
  const service = api([], { send, submissions: async () => [pending], deleteSubmission: async () => ({ ...pending, state: 'cancelled' }) })
  render(<ExecutionAssistant root="C:/workspace" api={service} settingsAPI={settingsAPI()}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  fireEvent.click(await screen.findByRole('button', { name: '撤回编辑' }))
  await screen.findByLabelText('切换引用范围：讲义.pptx，第 3 页')
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0]![0].fileContext?.references).toEqual(pending.fileContext?.references)
  await screen.findByLabelText('切换引用范围：讲义.pptx，第 7 页')
  expect(screen.queryByLabelText('切换引用范围：讲义.pptx，第 3 页')).toBeNull()
})

it.each([true, false])('keeps a withdrawn sheet choice across chats (removed: %s)', async removed => {
  const path = 'C:/workspace/old.xlsx'
  const pending: ExecutionSubmissionRecord = { ...queued, fileContext: {
    openFiles: [], references: [{ path, scope: 'sheet', focus: { sheet: 'S1' }, pinned: false }],
  } }
  const other = { ...conversation, conversationId: 'c2', title: '另一会话', inputDraft: '其他草稿' }
  const records = new Map([[conversation.conversationId, conversation], [other.conversationId, other]])
  let waiting = [pending]
  const send = vi.fn<ExecutionDesktopAPI['send']>(async input => ({
    conversation: structuredClone(conversation), submission: { ...queued, submissionId: input.submissionId },
  }))
  const service = api([], {
    send, workspace: async () => ({ workspace, conversations: [...records.values()] }),
    conversation: async (_, id) => records.get(id) ?? null,
    draft: async ({ conversationId, text, expectedRevision, draftTarget }) => {
      const saved = { ...records.get(conversationId)!, inputDraft: text, draftTarget, revision: expectedRevision + 1 }
      records.set(conversationId, saved)
      return saved
    },
    submissions: async () => waiting,
    deleteSubmission: async () => { waiting = []; return { ...pending, state: 'cancelled' } },
  })
  const captureDocuments = async () => [{
    documentId: 'glx', epoch: 'e', revision: 1, writable: [{ kind: 'document' as const }],
    selection: [{ kind: 'course-instance' as const, surfaceId: 'A', instanceId: 'one' }],
  }]
  render(<ExecutionAssistant root="C:/workspace" api={service} settingsAPI={settingsAPI()}
    captureDocuments={captureDocuments} prepareSend={vi.fn(async () => true)} />)
  fireEvent.click(await screen.findByRole('button', { name: '撤回编辑' }))
  const remove = await screen.findByRole('button', { name: '移除文件引用 old.xlsx' })
  if (removed) {
    fireEvent.click(remove)
    expect(remove).not.toBeInTheDocument()
  }
  const side = within(screen.getByRole('complementary', { name: '会话列表' }))
  fireEvent.click(side.getByRole('button', { name: other.title }))
  await screen.findByDisplayValue(other.inputDraft)
  fireEvent.click(side.getByRole('button', { name: conversation.title }))
  await screen.findByDisplayValue(queued.text)
  expect(!!screen.queryByRole('button', { name: '移除文件引用 old.xlsx' })).toBe(!removed)
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  const request = send.mock.calls[0]![0]
  expect(request.documents).toEqual([])
  expect(request.fileContext?.references).toEqual(removed ? [] : pending.fileContext?.references)
})

it('keeps the queue intact while files for another draft are being added', async () => {
  let finish!: () => void
  const select = vi.fn(() => new Promise<never[]>(resolve => { finish = () => resolve([]) }))
  vi.stubGlobal('desktopAPI', { attachments: { select } })
  try {
    const service = api([], { submissions: async () => [queued] })
    render(<ExecutionAssistant root="C:/workspace" api={service} settingsAPI={settingsAPI()}
      captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
    const edit = await screen.findByRole('button', { name: '撤回编辑' })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /添加附件/ }))
    await waitFor(() => expect(edit).toBeDisabled())
    expect(screen.getByRole('button', { name: '删除排队消息' })).toBeEnabled()
    await act(async () => finish())
    await waitFor(() => expect(edit).toBeEnabled())
    expect(service.deleteSubmission).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})

it('withdraws a waiting message for editing only after confirmation and cancellation', async () => {
  const remove = vi.fn<ExecutionDesktopAPI['deleteSubmission']>()
    .mockRejectedValueOnce(new Error('队列已经开始执行'))
    .mockResolvedValueOnce({ ...queued, state: 'cancelled' })
  const service = api([], { submissions: async () => [queued], deleteSubmission: remove })
  render(<ExecutionAssistant root="C:/workspace" api={service} settingsAPI={settingsAPI()}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  const edit = await screen.findByRole('button', { name: '撤回编辑' })
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  fireEvent.change(input, { target: { value: '下一份草稿' } })
  fireEvent.click(edit)
  fireEvent.click(await screen.findByRole('button', { name: '保留当前输入' }))
  expect(input).toHaveValue('下一份草稿')
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(edit)
  fireEvent.click(await screen.findByRole('button', { name: '撤回并替换' }))
  await screen.findByText('队列已经开始执行')
  expect(input).toHaveValue('下一份草稿')
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.click(edit)
  await waitFor(() => expect(input).toHaveValue(queued.text))
  expect(input).toHaveFocus()
  expect(screen.queryByRole('article', { name: '待处理消息' })).toBeNull()
  expect(service.send).not.toHaveBeenCalled()
})

it('M07-T07 a queued message can run now: Main stops the current task and starts that same accepted submission', async () => {
  const send = vi.fn<ExecutionDesktopAPI['send']>()
  const deleteSubmission = vi.fn<ExecutionDesktopAPI['deleteSubmission']>()
  const runQueued = vi.fn<NonNullable<ExecutionDesktopAPI['runQueued']>>(async () => ({ submission: { ...queued, state: 'accepted' }, conversation: structuredClone(conversation) }))
  render(<ExecutionAssistant root="C:/workspace" api={api([], { submissions: vi.fn(async () => [queued]), deleteSubmission, send, runQueued })} settingsAPI={settingsAPI()}
    captureDocuments={vi.fn(async () => [])} prepareSend={vi.fn(async () => true)} />)
  fireEvent.click(await screen.findByRole('button', { name: '立即执行（先停止当前任务）' }))
  await waitFor(() => expect(runQueued).toHaveBeenCalledTimes(1))
  // The accepted payload and identity are reused; no new message is sent and the queue entry is not deleted.
  expect(runQueued).toHaveBeenCalledWith({ workspaceId: 'workspace', conversationId: 'c1', submissionId: queued.submissionId })
  expect(send).not.toHaveBeenCalled()
  expect(deleteSubmission).not.toHaveBeenCalled()
})
