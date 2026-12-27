import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SelectionQuickBar } from '../../src/renderer/editing/quickbar/SelectionQuickBar'
import { HtmlTargetAiButton } from '../../src/renderer/documentFiles/html/HtmlTargetAiButton'
import { ElementTextCardLayer } from '../../src/renderer/workbench/elementCards/ElementTextCards'
import { ElementAiButton, ElementAiCard } from '../../src/renderer/workbench/elementCards/ElementAiCard'
import { RegionDraftModel } from '../../src/renderer/workbench/attachments/regionDraftModel'
import { ElementCardIndicator } from '../../src/renderer/workbench/elementCards/ElementCardIndicator'
import { ElementCardController, elementCardKey, elementCards, textCardLabel, type ElementCardView } from '../../src/renderer/workbench/elementCards/elementCardController'
import { workbenchSelection, type SelectionCapture } from '../../src/renderer/workbench/SelectionContextController'
import type { ConversationElementScope, ConversationRecord } from '../../src/shared/workbench/conversations'
import { inputAttachmentReferenceSchema } from '../../src/shared/workbench/attachments'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { directOutputIssue, type ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { executionDesktopRequestSchema, type ElementChangeView, type ElementRevertResult, type ExecutionDesktopAPI, type ExecutionSelectionTarget, type ExecutionSendInput, type ExecutionSubmissionRecord } from '../../src/shared/workbench/executionDesktop'
import type { ExecutionEvent } from '../../src/shared/workbench/executionEvents'
import type { ExecutionSettingsView } from '../../src/shared/workbench/executionSettings'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import { executionInputMessages } from '../../src/shared/workbench/executionInputMessages'
import { USER_QUESTION_TOOL, type UserQuestionView } from '../../src/shared/workbench/userQuestion'
import { OfficeSelectionHost, OfficeSelectionTools, type OfficeSelection } from '../../src/renderer/documentFiles/office/OfficeSelectionTools'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { createRef } from 'react'
import { glxInlinePoint, useGlxAiCard } from '../../src/renderer/glx/useGlxAiCard'
import { glxFocusReferences } from '../../src/renderer/glx/glxAiFocus'
import type { GlxInlineHit, InlinePlacement } from '../../src/renderer/glx/glxInlineTarget'
import { programReference } from '../../src/renderer/glx/glxProgramPoint'
import { createNamedSelectionFixture, sceneTarget } from '../helpers/g20NamedSelectionFixture'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'

// M15: every object has its own AI card. A card's AI may change only its object; requests to one object queue.
beforeEach(() => { vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () { return new DOMRect(100, 200, 120, 40) }) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const target = (authorKey: string) => ({ kind: 'html-author-field' as const, field: 'src' as const, authorKey,
  record: { kind: 'image' as const, binding: { kind: 'dom' as const, path: [{ tag: 'img', index: 0 }], baseline: authorKey + '.png' }, overrides: {} } })
const capture = (itemId: string): SelectionCapture => ({ documentId: 'doc', epoch: 'epoch', revision: 3, targets: [target(itemId)], label: '所选 1 个对象' })
const textCapture = (target: ExecutionSelectionTarget, revision: number): SelectionCapture => ({ documentId: 'doc', epoch: 'epoch', revision, targets: [target], label: '文字' })

function executionFixture() {
  const conversations = new Map<string, ConversationRecord>()
  const submissions: ExecutionSubmissionRecord[] = []
  const runs = new Map<string, ExecutionRunRecord>()
  const listeners = new Set<(event: ExecutionEvent) => void>()
  const timeline: ExecutionEvent[] = []
  const control = { next: 'accepted' as 'accepted' | 'queued' }
  const changes = new Map<string, ElementChangeView>()
  const reverts: ElementRevertResult[] = []
  let count = 0
  const run = (conversationId: string, runId: string): ExecutionRunRecord => ({
    schemaVersion: 1, runId, version: 1, input: { conversationId, taskId: 'task', instruction: 'instruction',
      selection: { connection: { id: 'connection', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'account',
        auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'token-plan' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }, model: 'model' }, documents: [] }, status: 'running', createdAt: 1, updatedAt: 1,
    messages: [], initialMessageCount: 0, requests: [], tools: [],
  })
  const api = {
    createConversation: vi.fn(async (workspaceId: string, title = '新会话', _home?: unknown, element?: ConversationElementScope) => {
      const created: ConversationRecord = { conversationId: `c${++count}`, workspaceId, title, messages: [], attachmentIds: [],
        runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] }, inputDraft: '', inputAttachments: [], frozenContextRefs: [],
        revision: 1, createdAt: 1, updatedAt: 1, ...(element ? { element } : {}) }
      conversations.set(created.conversationId, created)
      return structuredClone(created)
    }),
    conversation: vi.fn(async (_workspaceId: string, id: string) => structuredClone(conversations.get(id) ?? null)),
    setAdvancementMode: vi.fn(async (input: Parameters<NonNullable<ExecutionDesktopAPI['setAdvancementMode']>>[0]) => {
      const saved: ConversationRecord = { ...conversations.get(input.conversationId)!, advancementMode: input.advancementMode }
      conversations.set(saved.conversationId, saved)
      return structuredClone(saved)
    }),
    draft: vi.fn(async (input: Omit<ExecutionSendInput, 'submissionId' | 'mode'>) => {
      const current = conversations.get(input.conversationId)!
      const saved = { ...current, revision: current.revision + 1, inputDraft: input.text, inputAttachments: structuredClone(input.attachments ?? []),
        frozenContextRefs: input.documents.map(ref => ({ contextRefId: ref.documentId, documentId: ref.documentId,
          epoch: ref.epoch, revision: ref.revision, selection: ref.selection, writeScope: ref.writable })) }
      conversations.set(saved.conversationId, saved)
      return structuredClone(saved)
    }),
    send: vi.fn(async (input: ExecutionSendInput) => {
      const current = conversations.get(input.conversationId)!
      // As Main: a send names the revision it saw; across contextBridge only the fixed message arrives.
      if (input.expectedRevision !== current.revision) throw new Error(`消息尚未发送：${executionInputMessages['conversation-draft-changed'][0]}`)
      const saved = { ...current, revision: current.revision + 1, inputDraft: '', inputAttachments: [], ...(input.advancementMode ? { advancementMode: input.advancementMode } : {}) }
      conversations.set(saved.conversationId, saved)
      const runId = control.next === 'accepted' ? `run-${submissions.length + 1}` : undefined
      const submission: ExecutionSubmissionRecord = { submissionId: input.submissionId, workspaceId: input.workspaceId, conversationId: input.conversationId,
        state: control.next, mode: input.mode ?? 'queue', text: input.text, documents: input.documents, attachments: structuredClone(input.attachments ?? []),
        model: { provider: 'fixture', model: 'fixture-model', accountId: 'account', billing: 'token-plan' }, createdAt: 2, updatedAt: 2, ...(runId ? { runId } : {}) }
      submissions.push(submission)
      if (runId) runs.set(runId, run(input.conversationId, runId))
      return { submission: structuredClone(submission), conversation: structuredClone(saved), ...(runId ? { run: structuredClone(runs.get(runId)!) } : {}) }
    }),
    submission: vi.fn(async (input: Parameters<ExecutionDesktopAPI['submission']>[0]) => {
      executionDesktopRequestSchema.parse({ type: 'submission', ...input })
      return structuredClone(submissions.find(value => value.submissionId === input.submissionId) ?? null)
    }),
    deleteSubmission: vi.fn(async (input: Parameters<ExecutionDesktopAPI['deleteSubmission']>[0]) => {
      executionDesktopRequestSchema.parse({ type: 'delete-submission', ...input })
      const item = submissions.find(value => value.submissionId === input.submissionId)!
      item.state = 'cancelled'
      return structuredClone(item)
    }),
    submissions: vi.fn(async () => structuredClone(submissions)),
    run: vi.fn(async (runId: string) => structuredClone(runs.get(runId) ?? null)),
    stop: vi.fn(async () => null),
    pauseQueue: vi.fn(async () => { submissions.forEach(item => { if (item.state === 'queued') item.queuePausedReason = 'user' }) }),
    resumeQueue: vi.fn(async () => { submissions.forEach(item => { delete item.queuePausedReason }) }),
    events: vi.fn(async (_conversationId: string, after = 0) => {
      const events = timeline.filter(event => event.sequence > after)
      return { events, cursor: events.at(-1)?.sequence ?? after, hasMore: false }
    }),
    answer: vi.fn(async () => ({ runId: 'run-1' })),
    approve: vi.fn(async (_input: { runId: string; callId: string; decision: string }) => undefined),
    deleteConversation: vi.fn(async (input: { conversationId: string }) => { conversations.delete(input.conversationId) }),
    elementChange: vi.fn(async (submissionId: string): Promise<ElementChangeView> => changes.get(submissionId) ?? { submissionId, state: 'pending', fields: [] }),
    revertElement: vi.fn(async (_input: { submissionId: string; direction: 'undo' | 'redo'; force?: boolean }): Promise<ElementRevertResult> => reverts.shift()!),
    subscribe: vi.fn((listener: (event: ExecutionEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }),
  }
  /** The run of the first request asks the teacher a question. */
  const ask = (conversationId: string, question: UserQuestionView = { text: '改成哪种红？', multiple: false, options: [{ label: '正红' }, { label: '暗红' }] }) => {
    const base = { conversationId, taskId: 'task', runId: 'run-1', time: 1, source: 'builtin' as const }
    timeline.push(
      { ...base, eventId: 'e1', itemId: 'run-state', sequence: 1, type: 'run.state', update: 'snapshot', data: { status: 'waiting', label: '等待你的选择' } },
      { ...base, eventId: 'e2', itemId: 'request:0', sequence: 2, type: 'tool', update: 'snapshot', data: { toolName: USER_QUESTION_TOOL, label: '向你提问', status: 'waiting', question, text: question.text } },
    )
    for (const listener of listeners) listener(timeline.at(-1)!)
  }
  const proposeOfficeEdit = (conversationId: string, path: string, callId = 'office-edit-call') => {
    timeline.push({ conversationId, taskId: 'task', runId: 'run-1', time: 1, source: 'builtin',
      eventId: `proposal:${callId}`, itemId: callId, sequence: timeline.length + 1, type: 'tool', update: 'snapshot',
      data: { toolName: 'office.edit', label: '修改表格', status: 'approval',
        approval: { summary: '将 B2 改成 42', documents: [path], reason: 'ask', preview: 'Data!B2 = 42' } },
    })
    for (const listener of listeners) listener(timeline.at(-1)!)
  }
  /** The run of a request ends; Main has recorded what it changed on the object. */
  const finish = (conversationId: string, runId: string, change: Omit<ElementChangeView, 'submissionId'>, status: 'completed' | 'partial' = 'completed') => {
    const submission = submissions.find(value => value.runId === runId)!
    runs.set(runId, { ...runs.get(runId)!, status, ...(status === 'partial' ? { failure: { code: 'test-required-output-missing', message: '文字已修改，所需图片未生成。' } } : {}) })
    changes.set(submission.submissionId, { submissionId: submission.submissionId, ...change })
    const base = { conversationId, taskId: 'task', runId, time: 1, source: 'builtin' as const }
    timeline.push({ ...base, eventId: `end-${runId}`, itemId: 'run-end', sequence: timeline.length + 1, type: 'run.end', update: 'snapshot', data: { status } })
    for (const listener of listeners) listener(timeline.at(-1)!)
    return submission.submissionId
  }
  /** A run moves its conversation on (its replies, its state). */
  const progress = (conversationId: string) => {
    const current = conversations.get(conversationId)!
    conversations.set(conversationId, { ...current, revision: current.revision + 1 })
  }
  /** The run shows its reply as text; the conversation records it only after the run ended. */
  const say = (conversationId: string, runId: string, text: string) => {
    const base = { conversationId, taskId: 'task', runId, time: 1, source: 'builtin' as const }
    timeline.push({ ...base, eventId: `text-${runId}`, itemId: 'text', sequence: timeline.length + 1, type: 'text', update: 'snapshot', data: { text } })
    for (const listener of listeners) listener(timeline.at(-1)!)
  }
  return { api, control, ask, finish, progress, say, proposeOfficeEdit, reverts, submissions, changes, execution: api as unknown as ExecutionDesktopAPI }
}

const settings = (): ExecutionSettingsAPI => ({
  read: vi.fn(async (): Promise<ExecutionSettingsView> => ({ secureStorageAvailable: true,
    connections: [{ connection: { id: 'connection', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'account',
      auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'token-plan' }, capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } }, hasCredential: true, revoked: false }],
    profile: { revision: 1, updatedAt: '2026-09-26T00:00:00.000Z', roles: { conversation: { connectionId: 'connection', model: 'fixture-model' }, vision: null, imageGenerate: null, imageEdit: null } } })),
  knownModels: vi.fn(async () => []),
  probeCapabilities: vi.fn(async () => { throw new Error('unused') }), saveConnection: vi.fn(async () => { throw new Error('unused') }),
  saveProfile: vi.fn(async () => { throw new Error('unused') }), revokeConnection: vi.fn(async () => {}),
  setModelFavorite: vi.fn(async () => []),
  discoverModels: vi.fn(async () => { throw new Error('unused') }), startOAuthLogin: vi.fn(async () => { throw new Error('unused') }),
  oauthLoginStatus: vi.fn(async () => { throw new Error('unused') }), cancelOAuthLogin: vi.fn(async () => {}),
})

function documentsFixture() {
  const listeners = new Set<(event: { type: 'closed'; documentId: string }) => void>()
  const documents = { subscribe: vi.fn((listener: (event: { type: 'closed'; documentId: string }) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }) }
  return { documents: documents as unknown as Pick<DocumentHostAPI, 'subscribe'>, close: (documentId: string) => { for (const listener of listeners) listener({ type: 'closed', documentId }) } }
}

it('tracks the visible GLX caption in page coordinates rather than the hidden matching placement', () => {
  const view = render(<div className="glx-surface-world" data-zoom=".5">
    <div className="glx-surface-page" data-page-id="hidden" hidden />
    <div className="glx-surface-page" data-page-id="live">
      <div className="glx-surface-block" data-rotation="45" data-block-id="label"><div className="glx-inline-outline" /></div>
    </div>
  </div>)
  const page = view.container.querySelector<HTMLElement>('[data-page-id=live]')!
  Object.defineProperties(page, { offsetWidth: { value: 1000 }, offsetHeight: { value: 600 } })
  page.getBoundingClientRect = () => new DOMRect(30, 40, 500, 300)
  const picked = { path: 'header.html', revision: 3, blockId: 'label', hit: { text: '示意标题' } } as GlxInlineHit
  expect(glxInlinePoint(view.container, picked)).toEqual({ surfaceId: 'live', revision: 3, stateId: null, x: 260, y: 360, rendered: 'header.html · 示意标题' })
  expect(glxInlinePoint(view.container, { ...picked, blockId: 'other' })).toBeUndefined()
})

function pickedRegion(number: number, page: number) {
  return inputAttachmentReferenceSchema.parse({ attachmentId: crypto.randomUUID(), representationId: 'original-image',
    role: 'reference', delivery: 'inline', region: { id: crypto.randomUUID(), number, pinned: true, mode: 'rectangle',
      surfaceId: 'page-' + page, page, documentId: 'glx-card', revision: 1, capturedAt: 100,
      viewport: { width: 240, height: 140 }, crop: { x: 3, y: 6, width: 80, height: 50 }, candidates: [] } })
}

it('offers model setup once on an unsent card, keeping its draft until the user sends again', async () => {
  const f = executionFixture(), api = settings(), previous = window.desktopAPI
  vi.mocked(api.read).mockResolvedValueOnce({ ...await api.read(), connections: [] })
  const setup = vi.fn()
  window.desktopAPI = { execution: f.execution, executionSettings: api } as unknown as typeof previous
  elementCards.setWorkspace('workspace')
  elementCards.openModelSettings = setup
  const key = elementCards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  try {
    elementCards.reveal(key)
    render(<ElementAiCard cardKey={key} onClose={vi.fn()} capture={() => Promise.resolve(capture('a'))} />)
    const input = screen.getByRole('textbox', { name: 'AI 修改要求' })
    fireEvent.change(input, { target: { value: '保留字体，只改标题' } })
    const send = screen.getByRole('button', { name: '发送' })
    fireEvent.click(send)
    const connect = await screen.findByRole('button', { name: '打开模型设置' })
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(elementCards.view(key)).toMatchObject({ busy: false, entries: [] })
    fireEvent.click(connect)
    expect(setup).toHaveBeenCalledOnce()
    expect(input).toHaveFocus()
    expect(input).toHaveValue('保留字体，只改标题')
    expect(f.api.createConversation).not.toHaveBeenCalled()
    expect(f.api.send).not.toHaveBeenCalled()
    fireEvent.click(send)
    await waitFor(() => expect(f.api.send).toHaveBeenCalledOnce())
  } finally {
    elementCards.openModelSettings = undefined
    act(() => { elementCards.forgetDocument('doc'); elementCards.setWorkspace(null) })
    window.desktopAPI = previous
  }
})

it.each(['read-only', 'full'] as const)('keeps an HTML location in the private card reference and checks its revision on send (%s)', async permission => {
  const f = executionFixture()
  const reference = { documentId: 'doc', epoch: 'epoch', revision: 3,
    htmlFocus: { page: { index: 2, count: 5, title: '练习' }, element: { label: '标题 · 练习', location: 'main > section > h1' } } }
  let revision = 3
  const cards = new ElementCardController({ execution: () => f.execution, settings,
    snapshot: async () => ({ documentId: 'doc', epoch: 'epoch', revision } as DocumentSnapshot) })
  cards.setWorkspace('workspace')
  cards.setPermission(permission)
  const main = await f.api.createConversation('workspace', '普通对话')
  await f.api.draft({ workspaceId: 'workspace', conversationId: main.conversationId, expectedRevision: main.revision,
    documents: [], text: '保留主对话的输入', permission })
  const key = cards.openHtmlLocation('第 3 页 · 标题 · 练习', reference, { left: 50, top: 100 })
  cards.setDraft(key, '把标题加粗')
  expect(f.api.send).not.toHaveBeenCalled()
  revision = 4
  await expect(cards.send(key, '把标题加粗')).rejects.toThrow('网页已变化')
  expect(f.api.send).not.toHaveBeenCalled()
  expect(cards.view(key)?.draft).toBe('把标题加粗')
  const next = cards.openHtmlLocation('第 3 页 · 标题 · 练习', { ...reference, revision }, { left: 50, top: 100 })
  await cards.send(next, '把标题加粗')
  expect(f.api.send).toHaveBeenCalledOnce()
  const input = f.api.send.mock.calls[0][0]
  expect(input.conversationId).not.toBe(main.conversationId)
  expect(input.text).toBe('把标题加粗')
  expect(input.documents).toEqual([{ ...reference, revision, writable: permission === 'read-only' ? [] : [{ kind: 'document' }] }])
  expect(await f.api.conversation('workspace', main.conversationId)).toMatchObject({ inputDraft: '保留主对话的输入' })
})

it('persists a late screenshot for an already folded GLX card while a different draft is saving', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings })
  cards.setWorkspace('workspace')
  const first = cards.ensure({ documentId: 'doc', target: sceneTarget('first'), label: '标题' })
  const second = cards.ensure({ documentId: 'doc', target: sceneTarget('second'), label: '图例' })
  cards.dismiss(first)
  await cards.flushDrafts()
  const picture = pickedRegion(1, 2)
  const save = f.api.draft.getMockImplementation()!
  f.api.draft.mockImplementationOnce(async input => {
    cards.updateRegions(first, cards.view(first)!.regionOwner, [picture], [])
    return save(input)
  })
  cards.setDraft(second, '保留这条')
  await cards.flushDrafts()
  expect(await f.api.conversation('workspace', 'c1')).toMatchObject({ inputDraft: '保留这条' })
  expect(await f.api.conversation('workspace', 'c2')).toMatchObject({ inputDraft: '', inputAttachments: [picture] })
  expect(f.api.send).not.toHaveBeenCalled()
})

it('shows a failed save only on the folded card whose draft failed', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings })
  cards.setWorkspace('workspace')
  const first = cards.ensure({ documentId: 'doc', target: sceneTarget('first'), label: '标题' })
  const second = cards.ensure({ documentId: 'doc', target: sceneTarget('second'), label: '图例' })
  cards.setDraft(first, '第一条')
  cards.setDraft(second, '第二条')
  f.api.draft.mockRejectedValueOnce(new Error('标题草稿写入失败'))
  cards.dismiss(first)
  cards.dismiss(second)
  await waitFor(() => expect(cards.view(first)?.error).toContain('标题草稿写入失败'))
  expect(cards.view(second)?.error).toBeFalsy()
  expect(await f.api.conversation('workspace', 'c2')).toMatchObject({ inputDraft: '第二条' })
  expect(f.api.send).not.toHaveBeenCalled()
})

it('folds a GLX card with the observed document head without draining unrelated editor input', async () => {
  const f = executionFixture(), prepare = vi.fn()
  const cards = new ElementCardController({ execution: () => f.execution, settings, snapshot: prepare })
  cards.setWorkspace('workspace')
  const target = sceneTarget('first'), documentId = 'glx-fold'
  cards.setFocus(documentId, target.surfaceId, [{ documentId, epoch: 'e', revision: 2, writable: [] }])
  const key = cards.ensure({ documentId, target, label: '标题' })
  cards.setDraft(key, '保留这条')
  cards.dismiss(key)
  await cards.flushDrafts()
  expect(prepare).not.toHaveBeenCalled()
  expect(f.api.draft).toHaveBeenCalledWith(expect.objectContaining({ text: '保留这条',
    documents: [expect.objectContaining({ documentId, revision: 2, selection: [target] })] }))
})

it('keeps added GLX references on their own card while switching pages and never broadens its locked target', async () => {
  const f = executionFixture(), previous = window.desktopAPI, documentId = 'glx-readonly-pin'
  window.desktopAPI = { execution: f.execution, executionSettings: settings() } as unknown as typeof previous
  elementCards.setWorkspace('glx-local')
  elementCards.setPermission('workspace')
  const first = sceneTarget('first'), second = sceneTarget('second')
  const key = elementCards.ensure({ documentId, target: first, label: '标题' })
  const other = elementCards.ensure({ documentId, target: second, label: '图例' })
  const focus = (id: string) => elementCards.setFocus(documentId, first.surfaceId, [{
    documentId, epoch: 'e', revision: 1, writable: [{ kind: 'document' }], glxSelection: { pageId: first.surfaceId, blockIds: [id] },
  }])
  focus('first')
  elementCards.reveal(key)
  try {
    render(<ElementAiCard cardKey={key} onClose={vi.fn()}
      capture={async () => ({ documentId, epoch: 'e', revision: 1, targets: [first], label: '标题' })} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '按图例配色' } })
    fireEvent.click(screen.getByLabelText('本次仅修改此选区'))
    act(() => { elementCards.setDraft(other, '独立草稿'); elementCards.setFocus(documentId, 'other'); focus('second') })
    fireEvent.change(screen.getByLabelText('为本卡追加引用'), { target: { value: 'selection' } })
    expect(elementCards.view(other)).toMatchObject({ draft: '独立草稿', references: [] })
    expect(elementCards.view(key)).toMatchObject({ draft: '按图例配色', references: [{ writable: [], pinned: true, selection: [second] }] })
    fireEvent.change(screen.getByLabelText('为本卡追加引用'), { target: { value: 'file' } })
    fireEvent.click(screen.getByRole('button', { name: '移除补充引用 全作' }))
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(1))
    expect(f.api.send.mock.calls[0]![0].documents).toMatchObject([
      { selection: [first], writable: [first] }, { selection: [second], writable: [], pinned: true },
    ])
  } finally {
    cleanup(); elementCards.forgetDocument(documentId); elementCards.setWorkspace(null)
    elementCards.setFocus(null, null); window.desktopAPI = previous
  }
})

it('shows pinned GLX page, placement and media save status from the existing editor view without a second read', () => {
  const documentId = 'glx-card-view', previous = window.desktopAPI
  const read = vi.fn()
  window.desktopAPI = { documents: { read, subscribe: () => () => {} } } as unknown as typeof previous
  const base = { documentId, epoch: 'e', revision: 1, writable: [] }
  const model = createNamedSelectionFixture(), project = modelToProjectData(model)
  const snapshot: DocumentSnapshot = { ...base, model, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0,
    binding: { kind: 'file', path: 'C:/workspace/纸桥.glx', version: null, bindingVersion: 1 } }
  const key = elementCards.ensure({ documentId, target: sceneTarget('first'), label: '标题' })
  const root = createRef<HTMLDivElement>()
  function View({ current }: { current: DocumentSnapshot }) {
    useGlxAiCard({ documentId, project, snapshot: current, root, active: true, onPage: vi.fn(), select: vi.fn() })
    return <ElementAiCard cardKey={key} onClose={vi.fn()} />
  }
  const [media] = glxFocusReferences(project, base, { kind: 'media', sourcePath: 'first.html', pageId: 'start',
    blockId: 'first', draft: true, range: '海浪' })
  elementCards.reveal(key)
  elementCards.pinReference(key, { ...base, selection: [sceneTarget('second')] })
  elementCards.pinReference(key, { ...base, selection: [{ kind: 'course-surface', surfaceId: 'start' }] })
  elementCards.pinReference(key, media!)
  try {
    const result = render(<View current={snapshot}/>)
    expect(screen.getByText('当前稿尚未保存')).toBeVisible()
    result.rerender(<View current={{ ...snapshot, revision: 2, dirty: false }}/>)
    expect(screen.getByRole('button', { name: '移除补充引用 命名态选区 · second.html' })).toBeVisible()
    expect(screen.getByRole('button', { name: '移除补充引用 页面「命名态选区」' })).toBeVisible()
    expect(screen.getByRole('button', { name: /移除补充引用 .*海浪.*截取时未应用/ })).toBeVisible()
    expect(screen.getByText('当前稿已保存')).toBeVisible()
    expect(elementCards.view(key)?.references.at(-1)).toMatchObject({ ...media, writable: [], pinned: true })
    expect(read).not.toHaveBeenCalled()
    result.unmount()
    expect(elementCards.referenceView(documentId)).toBeUndefined()
  } finally {
    cleanup(); elementCards.forgetDocument(documentId); window.desktopAPI = previous
  }
})

it('preserves image-only GLX card drafts, including changes with the same text, without transferring a grant', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings })
  cards.setWorkspace('workspace')
  cards.setPermission('workspace')
  const block = sceneTarget('first'), documentId = 'glx-card'
  const key = cards.ensure({ documentId, target: block, label: '标题' })
  const owner = cards.view(key)!.regionOwner
  const one = pickedRegion(1, 1), two = pickedRegion(2, 4)
  cards.updateRegions(key, owner, [two], [])
  await cards.flushDrafts()
  expect(await f.api.conversation('workspace', 'c1')).toMatchObject({ inputDraft: '', inputAttachments: [two] })
  cards.updateRegions(key, owner, [one], [])
  await cards.flushDrafts()
  expect(await f.api.conversation('workspace', 'c1')).toMatchObject({ inputDraft: '', inputAttachments: [one, two] })
  expect(f.api.send).not.toHaveBeenCalled()
  cards.setFocus(documentId, 'other')
  expect(cards.visible()).toHaveLength(0)
  cards.setFocus(documentId, block.surfaceId)
  expect(cards.visible()[0]).toMatchObject({ attachments: [one, two], restrictToSelection: false })
  cards.reveal(key)
  cards.setDraft(key, '参考①改②')
  const selection = { documentId, epoch: 'epoch', revision: 3, targets: [block], label: '标题' }
  cards.setRegionBusy(key, owner, true)
  await expect(cards.send(key, '参考①改②', selection)).rejects.toThrow('准备')
  cards.setRegionBusy(key, owner, false)
  cards.setImageSupport(false)
  await expect(cards.send(key, '参考①改②', selection)).rejects.toThrow('不能接收图片')
  cards.setImageSupport(true)
  expect(f.api.send).not.toHaveBeenCalled()
  cards.setSelectionRestriction(key, true)
  await cards.send(key, '参考①改②', selection)
  expect(f.api.send).toHaveBeenCalledTimes(1)
  const sent = executionDesktopRequestSchema.parse({ type: 'send', ...f.api.send.mock.calls[0]![0] })
  expect(sent).toMatchObject({ mode: 'queue', attachments: [one, two], documents: [{ writable: [block] }] })
  expect(cards.view(key)).toMatchObject({ draft: '', attachments: [], restrictToSelection: false, entries: [{ attachments: [one, two] }] })
  cards.forgetDocument(documentId)
  cards.ensure({ documentId, target: block, label: '标题' })
  cards.updateRegions(key, owner, [two], [])
  expect(cards.view(key)?.attachments).toEqual([])
})

it('moves a pending capture and a pinned image into the GLX card, sends both once and can reuse the receipt', async () => {
  const f = executionFixture(), previous = window.desktopAPI, documentId = 'glx-card'
  const first = pickedRegion(1, 1), second = pickedRegion(2, 4)
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  const receive = vi.fn(async () => {
    await waiting
    return { id: second.attachmentId, representations: [{ kind: 'image', id: second.representationId }] }
  })
  window.desktopAPI = { execution: f.execution, executionSettings: settings(), captureAuthoringObservation: vi.fn(),
    attachments: { receive, readThumbnail: vi.fn().mockRejectedValue(new Error('no preview')) } } as unknown as typeof previous
  const other = new RegionDraftModel({ owner: 'main', label: '主输入', workspaceId: 'glx-cards', text: '底部原稿',
    attachments: [first], onChange: vi.fn(), report: vi.fn() }, vi.fn())
  const release = other.mount()
  other.capture({ id: second.region!.id!, delivery: 'image',
    result: Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), region: second.region! }) })
  elementCards.setWorkspace('glx-cards')
  const block = sceneTarget('first'), key = elementCards.ensure({ documentId, target: block, label: '标题' })
  elementCards.reveal(key)
  try {
    render(<ElementAiCard cardKey={key} onClose={vi.fn()}
      capture={async () => ({ documentId, epoch: 'e', revision: 1, targets: [block], label: '标题' })} />)
    const input = screen.getByRole('textbox'), send = screen.getByRole('button', { name: '发送' })
    fireEvent.change(input, { target: { value: '放大并对齐' } })
    await waitFor(() => expect(receive).toHaveBeenCalledTimes(1))
    for (const label of [/主输入 · ②/, /主输入 · ①/]) {
      fireEvent.click(screen.getByLabelText('移到这里'))
      fireEvent.click(screen.getByText(label))
    }
    expect(other.props).toMatchObject({ text: '底部原稿', attachments: [] })
    expect(send).toBeDisabled()
    expect(input).toHaveValue('放大并对齐')
    fireEvent.click(screen.getByTitle('插入编号 ①'))
    fireEvent.click(screen.getByTitle('插入编号 ②'))
    expect(input).toHaveValue('放大并对齐①②')
    await act(async () => { finish() })
    await waitFor(() => expect(send).toBeEnabled())
    fireEvent.click(send)
    await waitFor(() => expect(input).toHaveValue(''))
    expect(f.api.send).toHaveBeenCalledTimes(1)
    expect(f.submissions[0]?.attachments).toMatchObject([
      { attachmentId: second.attachmentId, region: { number: 1, page: 4 } },
      { attachmentId: first.attachmentId, region: { number: 2, page: 1 } },
    ])
    fireEvent.click(screen.getByRole('button', { name: /再引用选区②/ }))
    expect(elementCards.view(key)?.attachments).toMatchObject([
      { attachmentId: first.attachmentId, region: { number: 1, originMessage: f.submissions[0]!.submissionId } },
    ])
    expect(send).toBeDisabled()
  } finally {
    finish()
    act(() => { release(); elementCards.forgetDocument(documentId); elementCards.setWorkspace(null) })
    window.desktopAPI = previous
  }
})

it('keeps the indicated simulation move in the GLX card and sends its coordinates only after confirmation', async () => {
  const f = executionFixture(), previous = window.desktopAPI, documentId = 'glx-move'
  const root = createRef<HTMLDivElement>()
  const snapshot = { documentId, epoch: 'e', revision: 4, model: createNamedSelectionFixture() } as DocumentSnapshot
  window.desktopAPI = { execution: f.execution, executionSettings: settings() } as unknown as typeof previous
  const unregister = workbenchSelection.register(documentId, async () => snapshot)
  elementCards.setWorkspace('glx-move')
  elementCards.setPermission('workspace')
  const placement = { path: 'start.html', x: .5, y: .5, revision: 4, frame: { clientWidth: 640, clientHeight: 400 },
    source: '<canvas id="demo"></canvas><script src="./draw.js"></script>' } as InlinePlacement
  const hit = { box: [{ name: 'canvas', id: 'demo' }], rect: { x: 120, y: 100, width: 400, height: 200 } } as GlxInlineHit['hit']
  const project = { files: { 'draw.js': 'const y=20' } }
  const point = programReference(placement, hit, project, -70, 0)!
  expect(point.spot).toEqual({ x: .5, y: .5 })
  expect(programReference(placement, { ...hit, rect: { ...hit.rect, width: 0 } })).toBeUndefined()
  function Canvas() {
    const ask = useGlxAiCard({ documentId, root, active: true, onPage: vi.fn(), select: vi.fn() })
    return <div ref={root}>
      <div className="glx-surface-page" data-page-id="start" />
      <button onClick={() => ask([], point.hint)}>让 AI 移到这里</button>
      <ElementTextCardLayer />
    </div>
  }
  try {
    render(<Canvas />)
    fireEvent.click(screen.getByRole('button', { name: '让 AI 移到这里' }))
    const panel = within(await screen.findByRole('dialog', { name: /AI 修改：让 AI 移到这里/ }))
    expect(f.api.send).not.toHaveBeenCalled()
    fireEvent.change(panel.getByRole('textbox'), { target: { value: '移动圆点' } })
    fireEvent.click(panel.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(1))
    expect(f.submissions[0]?.text).toContain('从 (200, 100) 到 (130, 100) · start.html · canvas#demo')
    expect(f.submissions[0]?.text).toContain('原稿版本 4 · draw.js')
    expect(f.submissions[0]?.documents[0]).toMatchObject({
      documentId, revision: 4, selection: [{ kind: 'course-surface', surfaceId: 'start' }],
    })
  } finally {
    unregister()
    act(() => { elementCards.forgetDocument(documentId); elementCards.setWorkspace(null); elementCards.setPermission('full') })
    window.desktopAPI = previous
  }
})

it('fits GLX drafts inside the live canvas and restores the correct object, input and lock from a compact tab', async () => {
  const documentId = 'bridge-drafts', root = createRef<HTMLDivElement>()
  const project = modelToProjectData(createNamedSelectionFixture())
  project.canvas.blocks[0]!.name = '波纹桥'
  const onPage = vi.fn(), select = vi.fn()
  let narrow = false
  vi.stubGlobal('innerWidth', 1612)
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this.matches('.element-text-card')) return new DOMRect(0, 0, 320, 246)
    if (this.dataset.blockId) return new DOMRect(this.dataset.blockId === 'first' ? (narrow ? 535 : 801) : 235, 268, 202, 118)
    return new DOMRect(175, 128, narrow ? 645 : 1145, narrow ? 410 : 572)
  })
  function Canvas() {
    const ask = useGlxAiCard({ documentId, project, root, active: true, onPage, select })
    return <div ref={root} className="workspace">
      <div className="glx-surface-viewport">
        <div className="glx-surface-page" data-page-id="start">
          <div className="glx-surface-block" data-block-id="first" />
          <div className="glx-surface-block" data-block-id="common" />
        </div>
      </div>
      <button onClick={() => ask(['first'])}>画面一</button>
      <button onClick={() => ask(['common'])}>画面二</button>
      <ElementTextCardLayer />
    </div>
  }
  try {
    render(<Canvas />)
    const panel = (name: string) => screen.getByRole('dialog', { name: 'AI 修改：' + name })
    fireEvent.click(screen.getByText('画面一'))
    const first = within(panel('波纹桥'))
    fireEvent.change(first.getByRole('textbox'), { target: { value: '改成浅橙' } })
    fireEvent.click(first.getByRole('checkbox'))
    fireEvent.pointerDown(screen.getByText('画面二'))
    fireEvent.click(screen.getByText('画面二'))
    const second = within(panel('common.html'))
    fireEvent.change(second.getByRole('textbox'), { target: { value: '换成淡青' } })
    expect(screen.getAllByRole('dialog')).toHaveLength(2)
    second.getByRole('textbox').focus()
    narrow = true
    vi.stubGlobal('innerWidth', 1112)
    fireEvent.resize(window)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const visible = panel('common.html')
    expect(parseFloat(visible.style.left)).toBeGreaterThanOrEqual(175)
    expect(parseFloat(visible.style.left) + 320).toBeLessThanOrEqual(820)
    expect(parseFloat(visible.style.top)).toBeGreaterThanOrEqual(128)
    expect(parseFloat(visible.style.top) + 246).toBeLessThanOrEqual(538)
    const tab = screen.getByRole('button', { name: '恢复 AI 草稿：波纹桥' })
    tab.focus()
    fireEvent.click(tab)
    await waitFor(() => expect(first.getByRole('textbox')).toHaveFocus())
    expect(first.getByRole('textbox')).toHaveValue('改成浅橙')
    expect(first.getByRole('checkbox')).toBeChecked()
    expect(select).toHaveBeenCalledWith(['first'])
    narrow = false
    vi.stubGlobal('innerWidth', 1612)
    fireEvent.resize(window)
    expect(screen.getAllByRole('dialog')).toHaveLength(2)
    expect(second.getByRole('textbox')).toHaveValue('换成淡青')
    expect(second.getByRole('checkbox')).not.toBeChecked()
  } finally {
    vi.unstubAllGlobals()
    act(() => { elementCards.forgetDocument(documentId) })
  }
})

it('navigates a GLX draft tab back across pages before measuring or focusing its original card', async () => {
  const documentId = 'bridge-return', root = createRef<HTMLDivElement>(), onPage = vi.fn(), select = vi.fn()
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
    if (this.matches('.element-text-card')) return new DOMRect(0, 0, 320, 246)
    if (this.dataset.blockId) return new DOMRect(535, 268, 202, 118)
    return new DOMRect(175, 128, 645, 410)
  })
  function Canvas({ page }: { page: string }) {
    const ask = useGlxAiCard({ documentId, root, active: true, onPage, select })
    return <div ref={root} className="workspace">
      <div className="glx-surface-viewport" key={page}>
        <div className="glx-surface-page" data-page-id={page}>
          <div className="glx-surface-block" data-block-id={page === 'start' ? 'first' : 'other'} />
        </div>
      </div>
      <button onClick={() => ask(['first'], '波纹桥')}>问桥图</button>
      <ElementTextCardLayer />
    </div>
  }
  try {
    elementCards.setFocus(documentId, 'start')
    const app = render(<Canvas page="start" />)
    fireEvent.click(screen.getByText('问桥图'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '改成浅橙' } })
    fireEvent.click(screen.getByLabelText('本次仅修改此选区'))
    app.rerender(<Canvas page="other" />)
    act(() => { workbenchSelection.glxFocusChanged(); elementCards.setFocus(documentId, 'other') })
    expect(workbenchSelection.targetView(documentId)?.rect(sceneTarget('first'))).toBeNull()
    expect(elementCards.visible()).toHaveLength(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '恢复 AI 草稿：波纹桥' }))
    expect(onPage).toHaveBeenCalledWith('start')
    expect(select).toHaveBeenCalledWith(['first'])
    // The destination may not be rendered on the first animation frame.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    expect(screen.queryByRole('textbox')).toBeNull()
    app.rerender(<Canvas page="start" />)
    act(() => { workbenchSelection.glxFocusChanged(); elementCards.setFocus(documentId, 'start') })
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus())
    expect(screen.getByRole('textbox')).toHaveValue('改成浅橙')
    expect(screen.getByLabelText('本次仅修改此选区')).toBeChecked()
    act(() => elementCards.setFocus('different-document', 'other'))
    expect(screen.queryByRole('button', { name: '恢复 AI 草稿：波纹桥' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    act(() => { elementCards.forgetDocument(documentId); elementCards.setFocus(null, null) })
  }
})

it('anchors a GLX group card to live objects and confines only its explicitly locked request', async () => {
  const f = executionFixture(), previous = window.desktopAPI, documentId = 'glx-card'
  const root = createRef<HTMLDivElement>(), onPage = vi.fn(), select = vi.fn()
  const snapshot = { documentId, epoch: 'e', revision: 1, model: createNamedSelectionFixture() } as DocumentSnapshot
  window.desktopAPI = { execution: f.execution, executionSettings: settings() } as unknown as typeof previous
  const unregister = workbenchSelection.register(documentId, async () => snapshot)
  elementCards.setWorkspace('glx-cards')
  elementCards.setPermission('workspace')
  const project = modelToProjectData(snapshot.model)
  function Canvas() {
    const ask = useGlxAiCard({ documentId, project, snapshot, root, active: true, onPage, select })
    return <div ref={root}>
      <div className="glx-surface-page" data-page-id="behind" hidden />
      <div className="glx-surface-page" data-page-id="start">
        <div className="glx-surface-block" data-block-id="first" />
        <div className="glx-surface-block" data-block-id="common" />
        <div className="glx-surface-block" data-block-id="second" hidden />
      </div>
      <button onClick={() => ask(['first', 'common'])}>按名称打开</button>
      <button onClick={() => ask(['first', 'common'], '主标题与配图')}>打开</button>
      <button onClick={() => ask(['second'])}>隐藏对象</button>
      <ElementTextCardLayer />
    </div>
  }
  try {
    render(<Canvas />)
    fireEvent.click(screen.getByText('隐藏对象'))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByText('按名称打开'))
    const named = within(screen.getByRole('dialog'))
    expect(named.getByText('first.html、common.html')).toHaveAttribute('title', 'first.html、common.html')
    expect(named.getByText(/改选.*不会改变/)).toHaveTextContent('2 个对象')
    fireEvent.click(screen.getByText('打开'))
    const panel = within(await screen.findByRole('dialog', { name: 'AI 修改：主标题与配图' }))
    const input = panel.getByRole('textbox'), lock = panel.getByRole('checkbox', { name: '本次仅修改此选区' })
    const targets = [sceneTarget('first'), sceneTarget('common')]
    expect(elementCardKey(documentId, targets[0]!, targets)).toBe(elementCardKey(documentId, targets[1]!, [...targets].reverse()))
    fireEvent.click(lock)
    expect(panel.getByText(/只修改打开卡片时选定的 2 个对象/)).toBeVisible()
    fireEvent.change(input, { target: { value: '统一尺寸' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229, isComposing: true })
    expect(f.api.send).not.toHaveBeenCalled()
    fireEvent.click(panel.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(1))
    expect(f.submissions[0]?.documents).toEqual([{ documentId, epoch: 'e', revision: 1, selection: targets, writable: targets }])
    expect(f.submissions[0]?.text).toContain('主标题与配图')
    await waitFor(() => expect(lock).not.toBeChecked())
    fireEvent.click(panel.getByRole('button', { name: '收起 AI 卡' }))
    expect(screen.queryByRole('dialog', { name: 'AI 修改：主标题与配图' })).toBeNull()
    expect(f.api.stop).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '恢复 AI 草稿：主标题与配图' }))
    const again = within(await screen.findByRole('dialog', { name: 'AI 修改：主标题与配图' }))
    fireEvent.change(again.getByRole('textbox'), { target: { value: '看看别页' } })
    fireEvent.click(again.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(2))
    expect(f.submissions[1]?.documents[0]).toMatchObject({ selection: targets, writable: [{ kind: 'document' }] })
    expect(f.submissions[0]?.documents[0]?.writable).toEqual(targets)
  } finally {
    unregister()
    act(() => { elementCards.forgetDocument(documentId); elementCards.setWorkspace(null); elementCards.setPermission('full') })
    window.desktopAPI = previous
  }
})

it.each(['context', 'restricted', 'unmapped'] as const)('keeps the opening selection of a temporary Office card in %s mode', async mode => {
  const f = executionFixture(), path = 'D:/example.xlsx', workspace = 'office-card-workspace'
  const previousAPI = window.desktopAPI
  window.desktopAPI = { execution: f.execution, executionSettings: settings() } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace(workspace)
  const permission = mode === 'restricted' ? 'ask' : 'workspace'
  elementCards.setPermission(permission)
  officeFocus.setOpenFiles([{ path, format: 'xlsx', bindingVersion: 1, fileVersion: 'original' }], path)
  const prepare = vi.fn(async () => officeFocus.updateBinding(path, { path, bindingVersion: 2, fileVersion: 'office-draft:prepared' }))
  const renderRange = (range: string, inputPending = true) => {
    const selection: OfficeSelection = { scope: 'range', focus: { sheet: 'Data', range }, label: `Data!${range}`,
      ...(mode === 'unmapped' ? { text: '供参考的原文' } : { editScope: { format: 'xlsx', sheet: 'Data', range } }) }
    return <OfficeSelectionHost.Provider value={{ path, prepare, inputPending }}>
      <div id="office-card-viewport" />
      <OfficeSelectionTools active selection={selection} selectionKey={range}
        viewport={() => document.getElementById('office-card-viewport')} measure={() => new DOMRect(100, 200, 120, 40)} />
    </OfficeSelectionHost.Provider>
  }
  const ui = render(renderRange('B2:C3'))
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
    const card = screen.getByRole('dialog', { name: 'AI 修改：Data!B2:C3' })
    const restrict = within(card).getByRole('checkbox', { name: '仅修改此选区' })
    expect(restrict).not.toBeChecked()
    if (mode === 'unmapped') expect(restrict).toBeDisabled()
    if (mode === 'restricted') fireEvent.click(restrict)
    ui.rerender(renderRange('D8'))
    const input = within(card).getByRole('textbox', { name: 'AI 修改要求' })
    fireEvent.change(input, { target: { value: '将数值翻倍' } })
    fireEvent.click(within(card).getByRole('button', { name: '发送' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(1))
    expect(prepare).toHaveBeenCalledTimes(1)
    const request = f.api.send.mock.calls[0]![0]
    expect(request).toMatchObject({
      permission, documents: [], fileContext: { references: [{ scope: 'range', focus: { sheet: 'Data', range: 'B2:C3' } }],
        officeCard: { path, bindingVersion: 2, fileVersion: 'office-draft:prepared', restrictToSelection: mode === 'restricted' } },
    })
    expect(request.fileContext?.officeCard?.selection).toEqual(mode === 'unmapped' ? undefined : { format: 'xlsx', sheet: 'Data', range: 'B2:C3' })
    if (mode === 'unmapped') expect(request.text).toContain('供参考的原文')
    if (permission === 'ask') {
      ui.rerender(renderRange('D8', false))
      act(() => f.proposeOfficeEdit('c1', path))
      expect(await within(card).findByLabelText('修改内容')).toHaveTextContent('Data!B2 = 42')
      expect(within(card).getByRole('button', { name: '本任务都允许' })).toBeEnabled()
      fireEvent.click(within(card).getByRole('button', { name: /^允许$/ }))
      await waitFor(() => expect(f.api.approve).toHaveBeenCalledWith({ runId: 'run-1', callId: 'office-edit-call', decision: 'allow' }))
      act(() => {
        officeFocus.updateBinding(path, { path, bindingVersion: 3, fileVersion: 'office-draft:after-first-edit' })
        f.proposeOfficeEdit('c1', path, 'next-office-edit-call')
      })
      await waitFor(() => expect(within(card).getByRole('button', { name: /^允许$/ })).toBeEnabled())
      fireEvent.click(within(card).getByRole('button', { name: /^允许$/ }))
      await waitFor(() => expect(f.api.approve).toHaveBeenCalledWith({ runId: 'run-1', callId: 'next-office-edit-call', decision: 'allow' }))
    }
    act(() => { f.finish('c1', 'run-1', { state: 'none', fields: [] }) })
    const close = within(card).getByRole('button', { name: '关闭 AI 卡' })
    await waitFor(() => expect(close).toBeEnabled())
    fireEvent.click(close)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'AI 修改：Data!B2:C3' })).toBeNull())
    expect(f.api.deleteConversation).toHaveBeenCalledTimes(1)
  } finally {
    ui.unmount()
    officeFocus.setOpenFiles([], null)
    elementCards.setWorkspace(null)
    elementCards.setPermission('full')
    window.desktopAPI = previousAPI
  }
})

it.each(['submissions', 'conversation', 'run'] as const)('preserves a task after a failed %s refresh and allows fold, reveal and retry', async read => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  cards.reveal(key)
  await cards.send(key, '修改标题', capture('a'))
  f.api[read].mockRejectedValueOnce(new Error('read unavailable'))
  f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'] })
  await waitFor(() => expect(cards.view(key)?.refreshError).toContain('任务可能仍在运行'))
  expect(cards.view(key)).toMatchObject({ busy: true, entries: [{ state: 'running', runId: 'run-1' }] })

  cards.dismiss(key)
  expect(cards.view(key)).toMatchObject({ dismissed: true, busy: true })
  expect(cards.active().map(card => card.key)).toEqual([key])
  expect(f.api.stop).not.toHaveBeenCalled()
  expect(f.api.deleteConversation).not.toHaveBeenCalled()

  cards.reveal(key)
  cards.retryRefresh(key)
  await waitFor(() => expect(cards.view(key)).toMatchObject({ dismissed: false, busy: false, refreshError: '', entries: [{ state: 'completed' }] }))
  expect(f.api.send).toHaveBeenCalledTimes(1)
  cards.forgetDocument('doc')
})

it('does not replace a successful refresh with an older read failure', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, '修改标题', capture('a'))
  let reject!: (reason: Error) => void
  f.api.submissions.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
  f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'] })
  cards.retryRefresh(key)
  await waitFor(() => expect(cards.view(key)).toMatchObject({ busy: false, refreshError: '', entries: [{ state: 'completed' }] }))
  reject(new Error('older read failed'))
  await act(async () => { await Promise.resolve() })
  expect(cards.view(key)).toMatchObject({ busy: false, refreshError: '' })
  cards.forgetDocument('doc')
})

it('shows retry and a non-stopping fold action when the visible card cannot refresh its task', async () => {
  const f = executionFixture(), d = documentsFixture()
  window.desktopAPI = { execution: f.execution, executionSettings: settings(), documents: d.documents } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace('workspace')
  const key = elementCards.ensure({ documentId: 'doc', target: target('refresh'), label: '标题' })
  elementCards.reveal(key)
  try {
    render(<><ElementTextCardLayer /><div data-element-card-anchor={elementCardKey('doc', target('refresh'))} /></>)
    await act(() => elementCards.send(key, '修改标题', capture('refresh')))
    f.api.submissions.mockRejectedValueOnce(new Error('read unavailable'))
    act(() => { f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'] }) })
    const card = screen.getByRole('dialog', { name: 'AI 修改：标题' })
    expect(await within(card).findByRole('alert')).toHaveTextContent('任务可能仍在运行')
    expect(within(card).getByRole('button', { name: '重试读取任务状态' })).toBeEnabled()
    fireEvent.click(within(card).getByRole('button', { name: '收起卡片（任务保留）' }))
    expect(screen.queryByRole('dialog', { name: 'AI 修改：标题' })).toBeNull()
    expect(elementCards.view(key)).toMatchObject({ dismissed: true, busy: true, entries: [{ state: 'running' }] })
    expect(f.api.stop).not.toHaveBeenCalled()
    expect(f.api.deleteConversation).not.toHaveBeenCalled()

    act(() => elementCards.reveal(key))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'AI 修改：标题' })).getByRole('button', { name: '重试读取任务状态' }))
    await screen.findByText('已完成', { exact: true })
    expect(screen.queryByText('任务状态暂不可读取', { exact: false })).toBeNull()
    expect(f.api.send).toHaveBeenCalledTimes(1)
  } finally {
    act(() => d.close('doc'))
    window.desktopAPI = undefined as unknown as typeof window.desktopAPI
  }
})

it('keeps a running text card reachable after a failed refresh even when its original capture is stale', async () => {
  const f = executionFixture()
  let revision = 1, source = 'hello'
  const snapshot = async () => ({ documentId: 'doc', epoch: 'epoch', revision, model: { kind: 'markdown', source, resources: { attachments: [] } } }) as unknown as DocumentSnapshot
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(), snapshot })
  cards.setWorkspace('workspace')
  const target = { kind: 'markdown-range' as const, from: 0, to: 5 }
  const key = cards.openText({ documentId: 'doc', target, capture: textCapture(target, 1), label: 'hello', anchor: { left: 10, top: 20 }, content: 'hello' })
  await cards.send(key, '修改文字')
  source = 'changed'; revision = 2
  f.api.submissions.mockRejectedValueOnce(new Error('read unavailable'))
  f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'], target: { ...target, to: 7 }, content: source, epoch: 'epoch', revision })
  await waitFor(() => expect(cards.view(key)?.refreshError).toContain('任务可能仍在运行'))
  expect(cards.matchesTextCapture(key, textCapture(target, 2))).toBe(false)
  cards.dismiss(key)
  expect(cards.view(key)).toMatchObject({ dismissed: false, busy: true })
  expect(cards.visible().map(card => card.key)).toContain(key)
  cards.retryRefresh(key)
  await waitFor(() => expect(cards.view(key)).toMatchObject({ busy: false, refreshError: '', entries: [{ state: 'completed' }] }))
  expect(f.api.send).toHaveBeenCalledTimes(1)
  expect(f.api.stop).not.toHaveBeenCalled()
  cards.forgetDocument('doc')
})

it('does not copy a host or card legacy preference into local edits', async () => {
  const f = executionFixture()
  const parent = await f.api.createConversation('workspace', '宿主会话')
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  await f.api.setAdvancementMode({ workspaceId: 'workspace', conversationId: parent.conversationId, advancementMode: 'stepwise' })
  const a = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(a, '局部修改', capture('a'))
  expect(f.api.send.mock.calls[0]![0]).toMatchObject({ conversationId: 'c2', expectedRevision: 1 })
  expect(f.api.send.mock.calls[0]![0].advancementMode).toBeUndefined()
  expect(f.api.setAdvancementMode).toHaveBeenCalledTimes(1)

  // Old card metadata may still exist on disk; it does not become a new instruction.
  await f.api.setAdvancementMode({ workspaceId: 'workspace', conversationId: 'c2', advancementMode: 'stepwise' })
  await cards.send(a, '先给我看修改建议，等确认后再改', capture('a'))
  expect(f.api.send.mock.calls[1]![0]).toMatchObject({ conversationId: 'c2', text: '先给我看修改建议，等确认后再改' })
  expect(f.api.send.mock.calls[1]![0].advancementMode).toBeUndefined()
  expect(f.api.setAdvancementMode).toHaveBeenCalledTimes(2)
  const b = cards.ensure({ documentId: 'doc', target: target('b'), label: '图示' })
  await cards.send(b, '修改另一对象', capture('b'))
  expect(f.api.send.mock.calls[2]![0]).toMatchObject({ conversationId: 'c3' })
  expect(f.api.send.mock.calls[2]![0].advancementMode).toBeUndefined()
  expect(f.api.setAdvancementMode).toHaveBeenCalledTimes(2)
})

it('sends a new card directly without setting a mode', async () => {
  const f = executionFixture()
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, '局部修改', capture('a'))
  expect(f.api.send.mock.calls[0]![0].advancementMode).toBeUndefined()
  expect(f.api.setAdvancementMode).not.toHaveBeenCalled()
})

it('M15 an explicitly restricted card sends only its object as writable, queues behind a busy request, asks inside the card and ends with its document', async () => {
  const f = executionFixture(), d = documentsFixture()
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(), documents: () => d.documents })
  cards.setWorkspace('workspace')
  cards.setPermission('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  expect(key).toBe(elementCardKey('doc', target('a')))
  expect(cards.view(key)).toMatchObject({ label: '标题', entries: [], busy: false })

  cards.setSelectionRestriction(key, true)
  await cards.send(key, ' 改成红色 ', capture('a'))
  expect(f.api.createConversation).toHaveBeenCalledWith('workspace', '标题', undefined, { kind: 'element', documentId: 'doc', label: '标题' })
  expect(f.api.send.mock.calls[0]![0]).toMatchObject({ workspaceId: 'workspace', conversationId: 'c1', text: '改成红色', mode: 'queue', permission: 'workspace',
    documents: [{ documentId: 'doc', epoch: 'epoch', revision: 3, selection: [target('a')], writable: [target('a')] }] })
  expect(cards.view(key)!.entries).toMatchObject([{ text: '改成红色', state: 'running', runId: 'run-1' }])

  // A second request to the same object waits in the same conversation.
  f.control.next = 'queued'
  await cards.send(key, '再大一点', capture('a'))
  expect(f.api.createConversation).toHaveBeenCalledTimes(1)
  expect(f.api.send.mock.calls[1]![0]).toMatchObject({ conversationId: 'c1', mode: 'queue' })
  expect(cards.view(key)!.entries.map(entry => entry.state)).toEqual(['running', 'queued'])
  expect(cards.active().map(card => card.key)).toEqual([key])

  // The run's question reaches the card; the answer goes back to that run.
  f.ask('c1')
  await waitFor(() => expect(cards.view(key)!.question).toMatchObject({ runId: 'run-1', callId: 'request:0' }))
  await cards.answer(key, 'run-1', 'request:0', { choices: [0] })
  expect(f.api.answer).toHaveBeenCalledWith({ runId: 'run-1', callId: 'request:0', answer: { choices: [0] } })

  // Another object is not this card's; in read-only mode nothing is writable.
  await expect(cards.send(key, '改它', capture('b'))).rejects.toThrow('选中的对象已改变')
  cards.setPermission('read-only')
  await cards.send(key, '这是什么颜色？', capture('a'))
  expect(f.api.send.mock.calls.at(-1)![0]).toMatchObject({ permission: 'read-only', documents: [{ selection: [target('a')], writable: [] }] })

  // Closing the document ends its cards.
  d.close('doc')
  expect(cards.view(key)).toBeNull()
  expect(cards.active()).toEqual([])
})

it('M15 the quick bar opens the card, the top bar shows cards at work and jumps back to them, and a deleted object hides its card', async () => {
  const f = executionFixture(), d = documentsFixture()
  window.desktopAPI = { execution: f.execution, executionSettings: settings(), documents: d.documents } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace('workspace')
  const existing = new Set(['a'])
  const jump = vi.fn((card: ElementCardView) => elementCards.requestOpen(card.key))
  const view = () => <>
    <ElementTextCardLayer />{existing.has('a') && <div data-element-card-anchor={elementCardKey('doc', target('a'))} />}
    <ElementCardIndicator documentId="doc" navigation={{ exists: card => card.target.kind === 'html-author-field' && existing.has(card.target.authorKey), jump }} />
    <SelectionQuickBar label="选中对象快捷工具" anchor={{ left: 100, top: 200, width: 120, height: 40 }} bounds={{ left: 0, top: 0, right: 1000, bottom: 800 }} selectionKey="doc:a">
      <ElementAiButton documentId="doc" target={target('a')} label="标题" capture={async () => capture('a')} />
    </SelectionQuickBar>
  </>
  try {
    const { rerender } = render(view())
    expect(screen.queryByRole('button', { name: /AI 进行中|AI 需回答/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
    const card = screen.getByRole('dialog', { name: 'AI 修改：标题' })
    expect(card).toHaveTextContent('告诉 AI 怎么修改这张图片。')
    const restriction = within(card).getByRole('checkbox', { name: '仅修改此选区' })
    expect(restriction).not.toBeChecked()
    fireEvent.click(restriction)
    expect(restriction).toBeChecked()
    const input = within(card).getByRole('textbox', { name: 'AI 修改要求' })
    fireEvent.change(input, { target: { value: '改成红色' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(within(card).getByRole('list', { name: '修改记录' })).toHaveTextContent('改成红色进行中…'))
    expect(f.api.send.mock.calls[0]![0].documents[0]!.writable).toEqual([target('a')])
    expect(screen.getByRole('button', { name: 'AI 修改' })).toHaveTextContent('AI 进行中')
    expect(screen.getByRole('button', { name: 'AI 进行中 1' })).toBeInTheDocument()

    // The run asks; the top bar says so and the card answers it.
    act(() => f.ask('c1'))
    await screen.findByRole('button', { name: 'AI 需回答 1' })
    const question = await within(card).findByRole('region', { name: 'AI 的提问' })
    fireEvent.click(within(question).getByRole('button', { name: '暗红' }))
    await waitFor(() => expect(f.api.answer).toHaveBeenCalledWith({ runId: 'run-1', callId: 'request:0', answer: { choices: [1] } }))

    // Waiting work survives deselection; the top bar keeps its entry.
    fireEvent.click(within(card).getByRole('button', { name: '收起 AI 卡' }))
    expect(screen.getByRole('dialog', { name: 'AI 修改：标题' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'AI 需回答 1' }))
    fireEvent.click(within(screen.getByRole('menu', { name: '元素 AI 卡' })).getByRole('menuitem', { name: '标题：需回答' }))
    expect(jump).toHaveBeenCalledWith(expect.objectContaining({ key: elementCardKey('doc', target('a')) }))
    expect(await screen.findByRole('dialog', { name: 'AI 修改：标题' })).toHaveTextContent('改成红色')

    // A deleted object's card is hidden from the top bar; undoing the deletion brings it back.
    existing.delete('a'); rerender(view())
    expect(screen.queryByRole('button', { name: /AI 需回答/ })).toBeNull()
    existing.add('a'); rerender(view())
    expect(screen.getByRole('button', { name: 'AI 需回答 1' })).toBeInTheDocument()
  } finally {
    act(() => d.close('doc'))
    window.desktopAPI = undefined as unknown as typeof window.desktopAPI
  }
})

it('M15 the card undoes and redoes its latest request, and asks before overwriting fields changed again since', async () => {
  const f = executionFixture(), d = documentsFixture()
  window.desktopAPI = { execution: f.execution, executionSettings: settings(), documents: d.documents } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace('workspace')
  try {
    render(<><ElementTextCardLayer /><div data-element-card-anchor={elementCardKey('doc', target('a'))} /><div data-element-card-anchor={elementCardKey('doc', target('partial'))} /><SelectionQuickBar label="选中对象快捷工具" anchor={{ left: 100, top: 200, width: 120, height: 40 }} bounds={{ left: 0, top: 0, right: 1000, bottom: 800 }} selectionKey="doc:a">
      <ElementAiButton documentId="doc" target={target('a')} label="标题" capture={async () => capture('a')} />
    </SelectionQuickBar></>)
    fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
    const card = screen.getByRole('dialog', { name: 'AI 修改：标题' })
    const undo = within(card).getByRole('button', { name: '撤销这张卡的 AI 修改' }), redo = within(card).getByRole('button', { name: '重做这张卡的 AI 修改' })
    expect(undo).toBeDisabled(); expect(redo).toBeDisabled()
    fireEvent.change(within(card).getByRole('textbox', { name: 'AI 修改要求' }), { target: { value: '改成红色' } })
    fireEvent.click(within(card).getByRole('button', { name: '发送' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(1))

    let submissionId = ''
    act(() => { submissionId = f.finish('c1', 'run-1', { state: 'applied', fields: ['文字颜色'] }) })
    await waitFor(() => expect(undo).toBeEnabled())
    expect(undo).toHaveAttribute('title', '撤销 AI 对文字颜色的修改')
    expect(within(card).getByRole('list', { name: '修改记录' })).toHaveTextContent('改成红色已完成')

    // The colour was changed again by hand: the card asks first and overwrites only when confirmed.
    f.reverts.push({ status: 'conflict', fields: ['文字颜色'] }, { status: 'applied', change: { submissionId, state: 'undone', fields: ['文字颜色'] } })
    fireEvent.click(undo)
    const confirm = await within(card).findByRole('alertdialog', { name: '确认撤销' })
    expect(confirm).toHaveTextContent('文字颜色在 AI 修改后又改过')
    fireEvent.click(within(confirm).getByRole('button', { name: '仍要撤销' }))
    await waitFor(() => expect(redo).toBeEnabled())
    expect(f.api.revertElement.mock.calls.map(call => call[0])).toEqual([{ submissionId, direction: 'undo' }, { submissionId, direction: 'undo', force: true }])
    expect(undo).toBeDisabled()
    expect(within(card).queryByRole('alertdialog')).toBeNull()

    f.reverts.push({ status: 'applied', change: { submissionId, state: 'applied', fields: ['文字颜色'] } })
    fireEvent.click(redo)
    await waitFor(() => expect(undo).toBeEnabled())
    expect(redo).toBeDisabled()
    expect(f.api.revertElement).toHaveBeenLastCalledWith({ submissionId, direction: 'redo' })
  } finally {
    act(() => d.close('doc'))
    window.desktopAPI = undefined as unknown as typeof window.desktopAPI
  }
})

it('sends a selected HTML heading as plain text only for the explicit click and retains normal editing and undo', async () => {
  const f = executionFixture(), previous = window.desktopAPI
  window.desktopAPI = { execution: f.execution, executionSettings: settings() } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace('html-workspace')
  const snapshot = { documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source: '<h1>旧标题</h1>', resources: { assets: {}, components: {} } } } as DocumentSnapshot
  const unregister = workbenchSelection.register('doc', async () => snapshot)
  const heading = { kind: 'html-author-field' as const, authorKey: 'heading', field: 'text' as const, source: { from: 4, to: 7 },
    record: { kind: 'text' as const, binding: { kind: 'dom' as const, path: [{ tag: 'h1', index: 0 }], textIndex: 0, baseline: '旧标题' }, overrides: {} } }
  try {
    render(<><ElementTextCardLayer /><HtmlTargetAiButton committed={snapshot} target={{
      report: { kind: 'text', handle: 'heading', domPath: [], rawText: '旧标题', sectionOrder: null, attributeName: null,
        rect: { x: 0, y: 0, width: 30, height: 12 }, scriptCreated: false, authoring: { authorKey: heading.authorKey, record: heading.record } },
      resolved: { handle: 'heading', status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1,
        targetKind: 'text', elementSpan: { start: 0, end: 12 }, valueSpan: { start: 4, end: 7 }, expectedRaw: '旧标题', attributeName: null } },
    }} /></>)
    fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
    const card = within(await screen.findByRole('dialog', { name: 'AI 修改：“旧标题”' }))
    const input = card.getByRole('textbox', { name: 'AI 修改要求' })
    act(() => elementCards.setPermission('read-only'))
    expect(card.queryByRole('button', { name: '只改文字' })).toBeNull()
    act(() => elementCards.setPermission('full'))
    fireEvent.change(input, { target: { value: '改成新标题' } })
    fireEvent.click(card.getByRole('button', { name: '只改文字' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledOnce())
    const first = f.api.send.mock.calls[0]![0]
    expect(first).toMatchObject({ text: '改成新标题', directOutput: 'text', contentOutput: { kind: 'content', documentId: 'doc', target: heading },
      documents: [{ selection: [heading], writable: [heading] }] })
    expect(directOutputIssue(first)).toBeUndefined()
    const change = { fields: ['文字'], target: heading, epoch: 'epoch', revision: 2, content: '新标题' }
    act(() => { f.finish('c1', 'run-1', { ...change, state: 'applied' }) })
    const undo = card.getByRole('button', { name: '撤销这张卡的 AI 修改' })
    await waitFor(() => expect(undo).toBeEnabled())
    const undone = { ...change, submissionId: first.submissionId, state: 'undone' as const, revision: 3, content: '旧标题' }
    f.changes.set(first.submissionId, undone)
    f.reverts.push({ status: 'applied', change: undone })
    fireEvent.click(undo)
    await waitFor(() => expect(card.getByRole('button', { name: '重做这张卡的 AI 修改' })).toBeEnabled())
    fireEvent.change(input, { target: { value: '标题加粗' } })
    // Releasing Shift while holding the Enter used for a newline must not submit.
    await act(async () => {
      expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false)
      expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true, shiftKey: true })).toBe(true)
    })
    expect(f.api.send).toHaveBeenCalledOnce()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(2))
    const normal = f.api.send.mock.calls[1]![0]
    expect(normal).not.toHaveProperty('directOutput')
    expect(normal).toMatchObject({ text: '标题加粗', contentOutput: first.contentOutput, documents: [{ revision: 3, writable: [{ kind: 'document' }] }] })
  } finally {
    act(() => { elementCards.forgetDocument('doc'); elementCards.setWorkspace(null); elementCards.setPermission('full') })
    unregister(); window.desktopAPI = previous
  }
})

it('offers explicit direct text only for the selected standalone program field without changing ordinary sends', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const root = { kind: 'course-surface' as const, surfaceId: 'program' }
  const field = { kind: 'html-author-field' as const, field: 'text' as const, authorKey: 'marker',
    record: { kind: 'text' as const, binding: { kind: 'dom' as const, path: [{ tag: 'button', index: 0 }], textIndex: 0, baseline: '✦' }, overrides: {} } }
  const ensure = (target: ExecutionSelectionTarget) => cards.ensure({ documentId: 'doc', target, label: '所选内部文字' })
  const block = { kind: 'course-instance' as const, surfaceId: root.surfaceId, instanceId: 'heading' }
  expect(ensure(block)).not.toBe(ensure({ ...block, stateId: 'alternate' }))
  for (const other of [root, block, target('slide'), { ...field, record: { ...field.record, kind: 'image' as const } }])
    expect(cards.view(ensure(other))?.canDirectText).toBe(false)
  const key = ensure(field)
  cards.setPermission('read-only')
  expect(cards.view(key)?.canDirectText).toBe(false)
  cards.setPermission('workspace')
  expect(cards.view(key)?.canDirectText).toBe(true)
  await cards.send(key, '改为月', textCapture(field, 3), 'text')
  const direct = f.api.send.mock.calls[0]![0]
  expect(directOutputIssue(direct)).toBeUndefined()
  expect(direct).toMatchObject({ directOutput: 'text', contentOutput: { kind: 'content', documentId: 'doc', target: field },
    documents: [{ revision: 3, selection: [field], writable: [field] }] })
  await cards.send(key, '调整样式', textCapture(field, 3))
  const normal = f.api.send.mock.calls[1]![0]
  expect(normal).not.toHaveProperty('directOutput')
  expect(normal).not.toHaveProperty('contentOutput')
  expect(normal.documents[0]!.writable).toEqual([{ kind: 'document' }])
})

it('presents the three versions after the author has moved to another field, without a second request', async () => {
  const previous = window.desktopAPI, f = executionFixture()
  window.desktopAPI = { execution: f.execution, executionSettings: settings() } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace('workspace')
  elementCards.setPermission('workspace')
  const field: ExecutionSelectionTarget = { kind: 'html-author-field', field: 'text', authorKey: 'tip',
    record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: '观察哪里？' }, overrides: {} } }
  const key = elementCards.ensure({ documentId: 'doc', target: field, label: '提示' })
  try {
    elementCards.reveal(key)
    await elementCards.send(key, '让学生看边界', textCapture(field, 1), 'text')
    render(<ElementTextCardLayer />) // No anchor for the old selection.
    act(() => f.ask('c1', { text: '原句\n观察哪里？', multiple: false, compareText: true, options: [
      { label: '保留现句', description: '再试试。' }, { label: '采用建议', description: '耳尖在虚线哪一侧？' },
    ] }))
    const panel = await screen.findByRole('region', { name: '核对文字修改' })
    expect(panel).toHaveTextContent('观察哪里？')
    expect(panel).toHaveTextContent('再试试。')
    expect(panel).toHaveTextContent('耳尖在虚线哪一侧？')
    fireEvent.click(within(panel).getByRole('button', { name: '保留现句' }))
    await waitFor(() => expect(f.api.answer).toHaveBeenCalledWith({ runId: 'run-1', callId: 'request:0', answer: { choices: [0] } }))
    expect(f.api.send).toHaveBeenCalledTimes(1)
  } finally {
    act(() => { elementCards.forgetDocument('doc'); elementCards.setWorkspace(null); elementCards.setPermission('full') })
    window.desktopAPI = previous
  }
})

it('does not offer direct text output for an HTML image or a field without a content target', () => {
  const cards = new ElementCardController({ execution: () => undefined, settings: () => undefined })
  const image = { kind: 'html-author-field' as const, field: 'src' as const, authorKey: 'photo',
    record: { kind: 'image' as const, binding: { kind: 'dom' as const, path: [{ tag: 'img', index: 0 }], baseline: 'a.png' }, overrides: {} } }
  const location = { documentId: 'doc', label: '图片', anchor: { left: 0, top: 0 } }
  const key = cards.openText({ ...location, target: image, capture: textCapture(image, 1), content: 'a.png',
    contentOutput: { kind: 'content', documentId: 'doc', target: image } })
  expect(cards.view(key)?.canDirectText).toBe(false)
  const text = { ...image, field: 'text' as const, record: { ...image.record, kind: 'text' as const } }
  cards.rebindText(key, { ...location, target: text, capture: textCapture(text, 2), content: '标题' })
  expect(cards.view(key)?.canDirectText).toBe(false)
})

it('keeps the last character of a truncated card title intact', () => {
  const start = '湖'.repeat(15)
  expect(textCardLabel(start + '🦢在水面')).toBe(`“${start}🦢…”`)
  expect(textCardLabel(' \n ')).toBe('空白文字')
})

it('M15 a text card sends to where its text is now, waits for the previous request, and ends when closed', async () => {
  const f = executionFixture(), d = documentsFixture()
  let source = '# 标题\n\n**加粗**文字\n', revision = 1
  const snapshot = async () => ({ documentId: 'doc', epoch: 'epoch', revision, model: { kind: 'markdown', source, resources: { attachments: [] } } }) as unknown as DocumentSnapshot
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(), documents: () => d.documents, snapshot })
  cards.setWorkspace('workspace')
  const first = { kind: 'markdown-range' as const, from: 8, to: 10 }
  const key = cards.openText({ documentId: 'doc', target: first, capture: textCapture(first, 1), label: '“加粗”', anchor: { left: 10, top: 20 }, content: '加粗' })
  expect(cards.texts()).toMatchObject([{ key, kind: 'text', anchor: { left: 10, top: 20 }, textLost: null }])
  expect(cards.active()).toEqual([])

  cards.setSelectionRestriction(key, true)
  await cards.send(key, '换个说法', undefined)
  expect(f.api.createConversation).toHaveBeenCalledWith('workspace', '“加粗”', undefined, { kind: 'element', documentId: 'doc', label: '“加粗”' })
  expect(f.api.send.mock.calls[0]![0].documents).toEqual([{ documentId: 'doc', epoch: 'epoch', revision: 1, selection: [first], writable: [first] }])
  // A follow-up waits until the AI has changed the text.
  await expect(cards.send(key, '再短一点', undefined)).rejects.toThrow('请等 AI 改完这一次再继续追问')

  // The request ends; Main says where the text is now, and the next request goes there.
  source = '# 标题\n\n**更粗的**文字\n'; revision = 2
  const moved = { kind: 'markdown-range' as const, from: 8, to: 11 }
  f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'], target: moved, content: '更粗的', epoch: 'epoch', revision: 2 })
  await waitFor(() => expect(cards.view(key)).toMatchObject({ busy: false, target: moved }))
  expect(cards.view(key)?.label).toBe('“更粗的”')
  await cards.send(key, '再短一点', undefined)
  expect(f.api.send.mock.calls[1]![0].documents).toEqual([{ documentId: 'doc', epoch: 'epoch', revision: 2, selection: [moved], writable: [moved] }])
  const second = f.finish('c1', 'run-2', { state: 'applied', fields: ['文字'], target: moved, content: '更粗的', epoch: 'epoch', revision: 2 })
  await waitFor(() => expect(cards.view(key)!.busy).toBe(false))

  // Someone rewrote that text: the card does not guess.
  source = '# 标题\n\n**别的**文字\n'; revision = 3
  // The Session-backed tracker reports the related replacement as untraceable; a renderer never relocates it.
  f.changes.set(second, { submissionId: second, state: 'applied', fields: ['文字'], unavailable: '这段文字已被改动' })
  await expect(cards.send(key, '还原', undefined)).rejects.toThrow('这段文字已找不到')
  // Closing ends the card and its conversation; the document keeps the changes.
  await cards.closeText(key)
  expect(cards.texts()).toEqual([])
  expect(f.api.deleteConversation).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'workspace', conversationId: 'c1' }))
})

it('refreshes a completed text target before follow-up and keeps a later explicit re-selection', async () => {
  const f = executionFixture()
  let source = 'P AAA ZZ', revision = 1
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(),
    snapshot: async () => ({ documentId: 'doc', epoch: 'epoch', revision, model: { kind: 'markdown', source } }) as DocumentSnapshot })
  cards.setWorkspace('workspace')
  const key = cards.openText({ documentId: 'doc', target: { kind: 'markdown-range', from: 2, to: 5 },
    capture: textCapture({ kind: 'markdown-range', from: 2, to: 5 }, 1),
    content: 'AAA', label: '文字', anchor: { left: 0, top: 0 } })
  await cards.send(key, '改写')
  source = 'P BBBB ZZ'; revision++
  const submissionId = f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'],
    target: { kind: 'markdown-range', from: 2, to: 6 }, content: 'BBBB', epoch: 'epoch', revision: 2 })
  await waitFor(() => expect(cards.view(key)!.busy).toBe(false))
  source = 'XP BBBB ZZ'; revision++
  f.changes.set(submissionId, { submissionId, state: 'applied', fields: ['文字'],
    target: { kind: 'markdown-range', from: 3, to: 7 }, content: 'BBBB', epoch: 'epoch', revision: 3 })
  await cards.send(key, '继续改')
  expect(f.api.send.mock.calls[1]![0].documents[0]!.selection).toEqual([{ kind: 'markdown-range', from: 3, to: 7 }])
  f.finish('c1', 'run-2', { state: 'applied', fields: ['文字'], target: { kind: 'markdown-range', from: 3, to: 7 }, content: 'BBBB', epoch: 'epoch', revision: 3 })
  await waitFor(() => expect(cards.view(key)!.busy).toBe(false))
  cards.rebindText(key, { documentId: 'doc', target: { kind: 'markdown-range', from: 8, to: 10 }, capture: textCapture({ kind: 'markdown-range', from: 8, to: 10 }, 3), content: 'ZZ', label: '新文字', anchor: { left: 0, top: 0 } })
  await cards.send(key, '改新选区')
  expect(f.api.send.mock.calls[2]![0].documents[0]!.selection).toEqual([{ kind: 'markdown-range', from: 8, to: 10 }])
})

it('keeps the confirmed change baseline when another edit arrives before follow-up preparation', async () => {
  const f = executionFixture()
  let source = 'P AAA ZZ', revision = 1
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(),
    snapshot: async () => ({ documentId: 'doc', epoch: 'epoch', revision, model: { kind: 'markdown', source } }) as DocumentSnapshot })
  cards.setWorkspace('workspace')
  const original = { kind: 'markdown-range' as const, from: 2, to: 5 }
  const key = cards.openText({ documentId: 'doc', target: original, capture: textCapture(original, 1), content: 'AAA', label: '文字', anchor: { left: 0, top: 0 } })
  await cards.send(key, '改写')
  source = 'P BBBB ZZ'; revision = 2
  f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'], target: { kind: 'markdown-range', from: 2, to: 6 },
    content: 'BBBB', epoch: 'epoch', revision: 2 })
  await waitFor(() => expect(cards.view(key)!.busy).toBe(false))
  source = 'PREFIX P BBBB ZZ'; revision = 3
  await cards.send(key, '继续修改原处')
  expect(f.api.send.mock.calls[1]![0].documents[0]).toMatchObject({ epoch: 'epoch', revision: 2,
    selection: [{ kind: 'markdown-range', from: 2, to: 6 }] })
})

it('preserves unsent card input once through conversation drafts, surfaces failures, and still ends on explicit close', async () => {
  const f = executionFixture(), selected = { kind: 'markdown-range' as const, from: 0, to: 4 }
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(),
    snapshot: async () => ({ documentId: 'doc', epoch: 'epoch', revision: 3, model: { kind: 'markdown', source: 'text' } }) as DocumentSnapshot })
  cards.setWorkspace('workspace')
  const key = cards.openText({ documentId: 'doc', target: selected, capture: textCapture(selected, 3), content: 'text', label: '文字', anchor: { left: 0, top: 0 } })
  cards.setSelectionRestriction(key, true)
  cards.setDraft(key, '  尚未发送的修改要求  ')
  const first = cards.flushDrafts()
  expect(cards.flushDrafts()).toBe(first)
  await first; await cards.flushDrafts()
  expect(f.api.createConversation).toHaveBeenCalledTimes(1)
  expect(f.api.draft).toHaveBeenCalledTimes(1)
  expect(f.api.draft.mock.calls[0]![0]).toMatchObject({ text: '  尚未发送的修改要求  ',
    documents: [{ documentId: 'doc', epoch: 'epoch', revision: 3, selection: [selected], writable: [selected] }] })
  expect(f.api.send).not.toHaveBeenCalled()
  expect(cards.view(key)!.draft).toBe('  尚未发送的修改要求  ')
  cards.setDraft(key, '继续输入')
  f.api.draft.mockRejectedValueOnce(new Error('无法保存草稿'))
  await expect(cards.flushDrafts()).rejects.toThrow('无法保存草稿')
  expect(cards.view(key)!.draft).toBe('继续输入')
  const persist = f.api.draft.getMockImplementation()!
  f.api.draft.mockImplementationOnce(async input => { cards.setDraft(key, '保存期间的最新输入'); return persist(input) })
  await cards.flushDrafts()
  expect((await f.api.conversation('workspace', 'c1'))!.inputDraft).toBe('保存期间的最新输入')
  await cards.closeText(key)
  expect(f.api.deleteConversation).toHaveBeenCalledTimes(1)
  expect(await f.api.conversation('workspace', 'c1')).toBeNull()
})

it('M15 a card sends against its conversation as it is now, while its earlier requests move it on', async () => {
  const f = executionFixture()
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, '改成红色', capture('a'))
  // The first request's run writes its progress into the conversation; the next request still goes out.
  f.progress('c1'); f.progress('c1')
  f.control.next = 'queued'
  await cards.send(key, '再大一点', capture('a'))
  expect(f.api.send.mock.calls[1]![0].expectedRevision).toBe(4)
  // Moved on again between reading it and sending: the card reads it once more and sends.
  const stale = await f.api.conversation('workspace', 'c1')
  f.progress('c1')
  f.api.conversation.mockResolvedValueOnce(stale)
  await cards.send(key, '再亮一点', capture('a'))
  expect(f.api.send).toHaveBeenCalledTimes(4)
  expect(cards.view(key)!.entries.map(entry => [entry.text, entry.state])).toEqual([['改成红色', 'running'], ['再大一点', 'queued'], ['再亮一点', 'queued']])
})

it('M15 a card shows a request\'s reply as its run showed it, before the conversation records it', async () => {
  const f = executionFixture()
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, '看看', capture('a'))
  f.say('c1', 'run-1', '看过了：是红色。')
  await waitFor(() => expect(cards.view(key)!.projection.items.some(item => item.type === 'text')).toBe(true))
  expect(cards.view(key)!.entries[0]!.reply).toBeUndefined()
})


it('M26 partial remains visible and terminal while an applied change stays undoable', async () => {
  const f = executionFixture(), d = documentsFixture()
  window.desktopAPI = { execution: f.execution, executionSettings: settings(), documents: d.documents } as unknown as typeof window.desktopAPI
  elementCards.setWorkspace('partial-workspace')
  try {
    render(<><ElementTextCardLayer /><div data-element-card-anchor={elementCardKey('doc', target('a'))} /><div data-element-card-anchor={elementCardKey('doc', target('partial'))} /><SelectionQuickBar label="选中对象快捷工具" anchor={{ left: 100, top: 200, width: 120, height: 40 }} bounds={{ left: 0, top: 0, right: 1000, bottom: 800 }} selectionKey="doc:partial">
      <ElementAiButton documentId="doc" target={target('partial')} label="部分交付" capture={async () => capture('partial')} />
    </SelectionQuickBar></>)
    fireEvent.click(screen.getByRole('button', { name: 'AI 修改' }))
    const card = screen.getByRole('dialog', { name: 'AI 修改：部分交付' })
    fireEvent.change(within(card).getByRole('textbox', { name: 'AI 修改要求' }), { target: { value: '改字并补图' } })
    fireEvent.click(within(card).getByRole('button', { name: '发送' }))
    await waitFor(() => expect(f.api.send).toHaveBeenCalledOnce())
    act(() => { f.finish('c1', 'run-1', { state: 'applied', fields: ['文字'] }, 'partial') })
    await within(card).findByText('部分完成', { exact: true })
    expect(within(card).queryByText('已完成', { exact: true })).toBeNull()
    expect(within(card).getByRole('alert')).toHaveTextContent('文字已修改，所需图片未生成。')
    await waitFor(() => expect(within(card).getByRole('button', { name: '撤销这张卡的 AI 修改' })).toBeEnabled())
    expect(elementCards.view(elementCardKey('doc', target('partial')))).toMatchObject({ busy: false, entries: [{ state: 'partial' }] })
    expect(f.api.elementChange).toHaveBeenCalled()
  } finally {
    act(() => d.close('doc'))
    window.desktopAPI = undefined as unknown as typeof window.desktopAPI
  }
})


it.each(['capture', 'settings', 'conversation'] as const)('does not send an invisible task when a text card closes during %s', async stage => {
  const f = executionFixture(), d = documentsFixture(), conf = settings()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  if (stage === 'settings') { const read = conf.read; conf.read = async () => { await gate; return read() } }
  if (stage === 'conversation') { const create = f.api.createConversation.getMockImplementation()!; f.api.createConversation.mockImplementation(async (...args) => { await gate; return create(...args) }) }
  const snapshot = { documentId: 'doc', epoch: 'epoch', revision: 3, model: { kind: 'markdown', source: 'text' } } as DocumentSnapshot
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => conf, documents: () => d.documents,
    snapshot: async () => { if (stage === 'capture') await gate; return snapshot } })
  cards.setWorkspace('workspace')
  const key = cards.openText({ documentId: 'doc', target: { kind: 'markdown-range', from: 0, to: 4 }, capture: textCapture({ kind: 'markdown-range', from: 0, to: 4 }, 3), label: '文字', content: 'text', anchor: { left: 20, top: 20 } })
  const sent = cards.send(key, '改写').catch(error => error)
  await waitFor(() => expect(cards.view(key)?.busy).toBe(true))
  if (stage === 'conversation') await waitFor(() => expect(f.api.createConversation).toHaveBeenCalledTimes(1))
  const closed = cards.closeText(key); release()
  await Promise.all([sent, closed])
  expect(f.api.send).not.toHaveBeenCalled()
  expect(cards.view(key)).toBeNull()
  if (stage === 'conversation') await waitFor(() => expect(f.api.deleteConversation).toHaveBeenCalledTimes(1))
})

it('keeps the next draft while a previous request completes, and cancels pending preparation', async () => {
  const f = executionFixture(), d = documentsFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(), documents: () => d.documents })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  cards.setDraft(key, '第一次修改')
  const sent = cards.send(key, '第一次修改', async () => { await gate; return capture('a') }).catch(error => error)
  await waitFor(() => expect(cards.view(key)?.busy).toBe(true))
  cards.setDraft(key, '下一次人工要求')
  await cards.stop(key); release(); await sent
  expect(f.api.send).not.toHaveBeenCalled()
  expect(cards.view(key)).toMatchObject({ draft: '下一次人工要求', busy: false })
  cards.forgetDocument('doc')
})


it('keeps a lost send ACK attached to its original submission until explicitly confirmed', async () => {
  const f = executionFixture(), d = documentsFixture()
  const api = f.execution
  const actual = f.api.send.getMockImplementation()!
  let lose = true
  f.api.send.mockImplementation(async input => {
    if (lose) { lose = false; throw new Error('transport lost before acknowledgement') }
    return actual(input)
  })
  const cards = new ElementCardController({ execution: () => api, settings: () => settings(), documents: () => d.documents })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  cards.setDraft(key, '原发送')
  const pictures = [pickedRegion(1, 2), pickedRegion(2, 5)]
  cards.updateRegions(key, cards.view(key)!.regionOwner, pictures, [])
  await expect(cards.send(key, '原发送', capture('a'))).rejects.toThrow()
  expect(cards.view(key)).toMatchObject({ unconfirmed: true, draft: '原发送', attachments: pictures })
  const originalId = f.api.send.mock.calls[0]![0].submissionId
  await expect(cards.send(key, '原发送', capture('a'))).rejects.toThrow('核对')
  expect(f.api.send).toHaveBeenCalledTimes(1)
  await cards.confirmSend(key)
  expect(f.api.send.mock.calls[1]![0].submissionId).toBe(originalId)
  expect(f.api.send.mock.calls[1]![0].attachments).toEqual(pictures)
  expect(cards.view(key)?.attachments).toEqual([])
  expect(f.submissions).toHaveLength(1)
  expect(cards.view(key)).toMatchObject({ unconfirmed: false, draft: '', busy: true, entries: [{ state: 'running' }] })
  expect(cards.view(key)?.entries[0].failure).toBeUndefined()
  cards.forgetDocument('doc')
})

it.each(['send', 'confirm'])('keeps the draft and unlocks a Studio card when Main refuses the %s', async stage => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.openStudio('镜头', (_, instruction) => '仅提案 ' + instruction)
  cards.setDraft(key, '改字幕')
  const refused = executionInputMessages['disclosed-settings-changed'][0]
  if (stage === 'confirm') f.api.send.mockRejectedValueOnce(new Error('lost ACK'))
  f.api.send.mockRejectedValueOnce(new Error(refused))
  if (stage === 'confirm') {
    await expect(cards.send(key, '改字幕')).rejects.toThrow('lost ACK')
    await expect(cards.confirmSend(key)).rejects.toThrow(refused)
  } else await expect(cards.send(key, '改字幕')).rejects.toThrow(refused)
  expect(cards.view(key)).toMatchObject({ draft: '改字幕', busy: false, unconfirmed: false, entries: [{ state: 'failed', failure: refused }] })
  await cards.closeTransient(key)
  expect(cards.view(key)).toBeNull()
})

it.each(['', '下一条'])('confirms an accepted Studio request once and retains only the newer input "%s"', async next => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const instruction = '/workflow 调整节点'
  const context = vi.fn((_id: string, text: string) => '仅提案 ' + text)
  const key = cards.openStudio('节点', context)
  cards.setDraft(key, instruction)
  const send = f.api.send.getMockImplementation()!
  f.api.send.mockImplementationOnce(async input => { await send(input); throw new Error('lost ACK') })
  f.api.submission.mockRejectedValueOnce(new Error('offline'))
  await expect(cards.send(key, instruction)).rejects.toThrow('lost ACK')
  const request = f.api.send.mock.calls[0]![0]
  expect(context).toHaveBeenCalledWith(request.submissionId, instruction)
  expect(request).toMatchObject({ permission: 'read-only', documents: [], text: '仅提案 ' + instruction })
  if (next) cards.setDraft(key, next)
  await cards.confirmSend(key)
  expect(f.api.send).toHaveBeenCalledTimes(1)
  expect(cards.view(key)).toMatchObject({ unconfirmed: false, draft: next, busy: true, entries: [{ state: 'running', text: instruction }] })
  f.finish(request.conversationId, 'run-1', { state: 'none', fields: [] })
  await waitFor(() => expect(cards.view(key)).toMatchObject({ busy: false, entries: [{ state: 'completed' }] }))
  await cards.closeTransient(key)
})

it('cancels a queued submission by its IPC identity when stopped while awaiting the send ACK', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.openStudio('镜头', (_, instruction) => '仅提案 ' + instruction)
  f.control.next = 'queued'
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const send = f.api.send.getMockImplementation()!
  f.api.send.mockImplementationOnce(async input => { const result = await send(input); await gate; return result })
  const sent = cards.send(key, '改字幕')
  await waitFor(() => expect(f.submissions).toHaveLength(1))
  await cards.stop(key)
  release()
  await sent
  expect(f.api.deleteSubmission).toHaveBeenCalledTimes(1)
  expect(cards.view(key)).toMatchObject({ busy: false, entries: [{ state: 'cancelled' }] })
  await cards.closeTransient(key)
})

it('retains control while a submitted text-card request awaits ACK and closes it afterwards', async () => {
  const f = executionFixture(), d = documentsFixture()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const original = f.api.send.getMockImplementation()!
  f.api.send.mockImplementation(async input => { const accepted = await original(input); await gate; return accepted })
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(), documents: () => d.documents,
    snapshot: async () => ({ documentId: 'doc', epoch: 'epoch', revision: 3, model: { kind: 'markdown', source: 'text' } }) as DocumentSnapshot })
  cards.setWorkspace('workspace')
  const key = cards.openText({ documentId: 'doc', target: { kind: 'markdown-range', from: 0, to: 4 }, capture: textCapture({ kind: 'markdown-range', from: 0, to: 4 }, 3), label: '文字', content: 'text', anchor: { left: 20, top: 20 } })
  const sent = cards.send(key, '改写')
  await waitFor(() => expect(f.api.send).toHaveBeenCalledTimes(1))
  const closed = cards.closeText(key)
  expect(cards.view(key)).toMatchObject({ closing: true })
  release(); await Promise.all([sent, closed])
  expect(cards.view(key)).toBeNull()
  expect(f.api.deleteConversation).toHaveBeenCalledTimes(1)
  expect(f.api.send).toHaveBeenCalledTimes(1)
})


it('keeps the original card stop target when the queued turn starts before pause returns', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, 'first', capture('a'))
  f.control.next = 'queued'; await cards.send(key, 'second', capture('a'))
  f.api.pauseQueue.mockImplementationOnce(async () => {
    f.finish('c1', 'run-1', { state: 'none', fields: [] })
    Object.assign(f.submissions[1]!, { state: 'accepted', runId: 'run-2' })
    cards.retryRefresh(key)
    await waitFor(() => expect(cards.view(key)!.entries.map(entry => entry.state)).toEqual(['completed', 'running']))
  })
  await cards.stop(key, true)
  expect(f.api.pauseQueue).toHaveBeenCalledWith(expect.objectContaining({ onlyIfPending: true }))
  expect(f.api.stop).toHaveBeenCalledWith('run-1')
  cards.forgetDocument('doc')
})

it('preserves a later card send awaiting ACK when stop-and-pause returns', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, 'first', capture('a'))
  f.control.next = 'queued'; await cards.send(key, 'second', capture('a'))
  let releasePause!: () => void, releaseAck!: () => void
  const pauseReply = new Promise<void>(resolve => { releasePause = resolve })
  const sendReply = new Promise<void>(resolve => { releaseAck = resolve })
  const pause = f.api.pauseQueue.getMockImplementation()!, send = f.api.send.getMockImplementation()!
  f.api.pauseQueue.mockImplementationOnce(async () => { await pause(); await pauseReply })
  const stopping = cards.stop(key, true)
  await waitFor(() => expect(f.submissions[1]!.queuePausedReason).toBe('user'))
  // The element card still accepts input while the pause acknowledgement is in flight.
  f.api.send.mockImplementationOnce(async input => {
    const result = await send(input)
    f.submissions[2]!.queuePausedReason = result.submission.queuePausedReason = 'user'
    await sendReply
    return result
  })
  const later = cards.send(key, 'third', capture('a'))
  await waitFor(() => expect(f.submissions).toHaveLength(3))
  releasePause(); await stopping
  releaseAck(); await later
  expect(f.api.stop).toHaveBeenCalledTimes(1)
  expect(f.api.stop).toHaveBeenCalledWith('run-1')
  expect(f.api.deleteSubmission).not.toHaveBeenCalled()
  expect(f.submissions.slice(1).map(item => item.state)).toEqual(['queued', 'queued'])
  cards.forgetDocument('doc')
})

it('pauses the accepted queue before stopping the card run and preserves a newer draft', async () => {
  const f = executionFixture(), cards = new ElementCardController({ execution: () => f.execution, settings: () => settings() })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, 'first', capture('a'))
  f.control.next = 'queued'; await cards.send(key, 'second', capture('a'))
  cards.setDraft(key, 'new teacher draft')
  await cards.stop(key, true)
  await waitFor(() => expect(cards.view(key)!.entries[1]!.queuePausedReason).toBe('user'))
  expect(f.api.pauseQueue.mock.invocationCallOrder[0]).toBeLessThan(f.api.stop.mock.invocationCallOrder[0]!)
  expect(cards.view(key)!.draft).toBe('new teacher draft')
  expect(f.submissions[1]!.state).toBe('queued')
  await cards.resumeQueue(key)
  await waitFor(() => expect(cards.view(key)!.entries[1]!.queuePausedReason).toBeUndefined())
  cards.forgetDocument('doc')
})


it('treats an element card as focus by default and freezes an explicit restriction per submission', async () => {
  const f = executionFixture(), d = documentsFixture()
  const cards = new ElementCardController({ execution: () => f.execution, settings: () => settings(), documents: () => d.documents })
  cards.setWorkspace('workspace')
  const key = cards.ensure({ documentId: 'doc', target: target('a'), label: '标题' })
  await cards.send(key, '调整这一页的标题与说明', capture('a'))
  expect(f.api.send.mock.calls[0]![0].documents[0]).toMatchObject({ selection: [target('a')], writable: [{ kind: 'document' }] })
  cards.setSelectionRestriction(key, true)
  f.control.next = 'queued'
  await cards.send(key, '仅修改标题', capture('a'))
  expect(f.api.send.mock.calls[1]![0].documents[0]).toMatchObject({ selection: [target('a')], writable: [target('a')] })
  expect(f.api.send.mock.calls[0]![0].documents[0].writable).toEqual([{ kind: 'document' }])
  act(() => d.close('doc'))
})
