import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionAssistant, type ExecutionAssistantHandle } from '../../src/renderer/workbench/ExecutionAssistant'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import { executionDesktopRequestSchema, type ExecutionDesktopAPI, type ExecutionDocumentReference, type ExecutionSubmissionRecord } from '../../src/shared/workbench/executionDesktop'
import { emptyExecutionProjection } from '../../src/shared/workbench/executionEvents'
import { executionFixture, settings } from '../helpers/elementCardFixture'

afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); localStorage.clear() })

const root = 'C:/workspace'
const text = '只修改起草时选中的标题'
const sheet = { path: root + '/old.xlsx', scope: 'sheet' as const, focus: { sheet: 'S1' }, pinned: false }
const block = (page: string) => ({ kind: 'course-instance' as const, surfaceId: page, instanceId: page + '1' })
const selection = (page: string): ExecutionDocumentReference[] => [{
  documentId: 'lesson', epoch: 'current', revision: 1, writable: [{ kind: 'document' }],
  glxSelection: { pageId: page, blockIds: [page + '1'] }, selection: [block(page)],
}]

function mount(documents: ExecutionDocumentReference[], withdraw = false) {
  const records = new Map<string, ConversationRecord>()
  function add(workspaceId: string, conversationId: string, title: string, inputDraft = '') {
    records.set(conversationId, { workspaceId, conversationId, title, inputDraft, inputAttachments: [], frozenContextRefs: [],
      messages: [], attachmentIds: [], runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] },
      revision: 1, createdAt: 1, updatedAt: 1 })
  }
  add('workspace', 'c1', '原会话')
  add('workspace', 'c2', '另一会话', '另一个草稿')
  add('other', 'c3', '其他工作区', '另一工作区草稿')
  const queued: ExecutionSubmissionRecord = { workspaceId: 'workspace', conversationId: 'c1',
    submissionId: '11111111-1111-4111-8111-111111111111', state: 'queued', mode: 'queue', text, documents: [], attachments: [],
    fileContext: { openFiles: [], references: [sheet] }, position: 1, createdAt: 1, updatedAt: 1,
    model: { provider: 'fixture', model: 'fixture-model', accountId: 'account', billing: 'token-plan' } }
  const send = vi.fn<ExecutionDesktopAPI['send']>(async input => ({
    conversation: { ...records.get(input.conversationId)!, inputDraft: '', revision: input.expectedRevision + 1 },
    submission: { ...queued, workspaceId: input.workspaceId, conversationId: input.conversationId, text: input.text,
      submissionId: input.submissionId, documents: input.documents, fileContext: input.fileContext },
  }))
  const conversations = async (id: string) => structuredClone([...records.values()].filter(r => r.workspaceId === id))
  const api: ExecutionDesktopAPI = {
    ...executionFixture().execution, conversations, send,
    workspace: async path => {
      const workspaceId = path === root ? 'workspace' : 'other'
      return { workspace: { workspaceId, rootPath: path!, managed: false, authorization: 'user-selected',
        revision: 1, createdAt: 1, updatedAt: 1 }, conversations: await conversations(workspaceId) }
    },
    conversation: async (_, id) => structuredClone(records.get(id) ?? null),
    draft: async input => {
      executionDesktopRequestSchema.parse({ type: 'draft', ...input })
      const saved: ConversationRecord = { ...records.get(input.conversationId)!, revision: input.expectedRevision + 1,
        inputDraft: input.text, inputAttachments: input.attachments ?? [], draftTarget: input.draftTarget,
        frozenContextRefs: input.documents.map(({ documentId, epoch, revision, selection, glxSelection, canvasPoint,
          displayLabel, htmlFocus, writable, pinned, referenceId }) => ({
          contextRefId: referenceId ?? documentId, documentId, epoch, revision, selection, glxSelection, canvasPoint,
          displayLabel, htmlFocus, writeScope: writable, pinned, referenceId,
        })) }
      records.set(input.conversationId, structuredClone(saved))
      return structuredClone(saved)
    },
    submissions: async ({ conversationId }) => withdraw && conversationId === 'c1' ? [structuredClone(queued)] : [],
    deleteSubmission: async () => { withdraw = false; return { ...queued, state: 'cancelled' } },
    timeline: async id => emptyExecutionProjection(id), edits: async () => [], subscribeEdits: () => () => {},
  }
  const ref = createRef<ExecutionAssistantHandle>(), settingsAPI = settings()
  const ui = (path: string) => <ExecutionAssistant ref={ref} root={path} api={api} settingsAPI={settingsAPI}
    captureDocuments={async () => structuredClone(documents)} prepareSend={async () => true} />
  const view = render(ui(root))
  async function switchToOther() {
    // LessonWorkspaceHost preserves the active input before changing root.
    await act(async () => ref.current!.preserveDraft())
    view.rerender(ui('C:/other'))
    await screen.findByDisplayValue('另一工作区草稿')
  }
  return {
    switchToOther,
    delayReply(state: 'failed' | 'accepted') {
      let release!: () => void
      const pending = new Promise<void>(resolve => { release = resolve })
      send.mockImplementationOnce(async input => {
        const original = structuredClone(records.get(input.conversationId)!)
        await pending
        const conversation = state === 'failed' ? original : { ...original, inputDraft: '', draftTarget: undefined,
          revision: original.revision + 1 }
        return { conversation, submission: { ...queued, submissionId: input.submissionId, workspaceId: input.workspaceId,
          conversationId: input.conversationId, text: input.text, documents: input.documents, fileContext: input.fileContext, state,
          ...(state === 'failed' ? { failure: { code: 'not-accepted', message: '原工作区发送失败' } } : { runId: 'old-run' }) } }
      })
      return release
    },
    async switchChats(next = documents) {
      const select = (name: string) => fireEvent.click(within(screen.getByRole('complementary', { name: '会话列表' })).getByRole('button', { name }))
      select('另一会话')
      await screen.findByDisplayValue('另一个草稿')
      documents = next
      select('原会话')
      await screen.findByDisplayValue(text)
    },
    async switchWorkspaces() {
      await switchToOther()
      await act(async () => ref.current!.preserveDraft())
      view.rerender(ui(root))
      await screen.findByDisplayValue(text)
    },
    async submit(expected = { workspaceId: 'workspace', conversationId: 'c1', text }) {
      await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeEnabled())
      const i = send.mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: '发送' }))
      await waitFor(() => expect(send).toHaveBeenCalledTimes(i + 1))
      const request = send.mock.calls[i]![0]
      executionDesktopRequestSchema.parse({ type: 'send', ...request })
      expect(request).toMatchObject(expected)
      return request
    },
  }
}

it.each([false, true])('keeps the original GLX selection decision when returning to a draft (removed %s)', async removed => {
  const app = mount(selection('A'))
  const page = await screen.findByRole('button', { name: /移除引用.*当前页面/ })
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: text } })
  if (removed) {
    fireEvent.click(page)
    await waitFor(() => expect(screen.queryByRole('button', { name: /移除引用/ })).toBeNull())
  }
  await app.switchChats(selection(removed ? 'A' : 'B'))
  const sent = await app.submit()
  const selections = sent.documents.flatMap(d => d.selection ?? [])
  if (removed) expect(sent.documents).toEqual([])
  else {
    expect(selections).toContainEqual(block('A'))
    expect(selections).not.toContainEqual(block('B'))
  }
})

it('does not restore a removed automatic sheet when returning to an ordinary draft', async () => {
  officeFocus.setOpenFiles([{ path: sheet.path, format: 'xlsx' }], sheet.path)
  officeFocus.updateLocation(sheet.path, sheet.focus)
  const app = mount([])
  const remove = await screen.findByRole('button', { name: '移除文件引用 old.xlsx' })
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: text } })
  fireEvent.click(remove)
  await app.switchChats()
  expect((await app.submit()).fileContext?.references).toEqual([])
})

it.each([false, true])('keeps the withdrawn sheet choice across workspaces without adding the current GLX (removed %s)', async removed => {
  const app = mount(selection('B'), true)
  fireEvent.click(await screen.findByRole('button', { name: '撤回编辑' }))
  const remove = await screen.findByRole('button', { name: '移除文件引用 old.xlsx' })
  if (removed) fireEvent.click(remove)
  await app.switchWorkspaces()
  const sent = await app.submit()
  expect(sent.documents).toEqual([])
  expect(sent.fileContext?.references).toEqual(removed ? [] : [sheet])
})

it.each(['failed', 'accepted'] as const)('ignores a delayed %s send from the previous workspace without replacing the current draft or sheet', async state => {
  const app = mount([], true)
  const release = app.delayReply(state)
  fireEvent.click(await screen.findByRole('button', { name: '撤回编辑' }))
  await screen.findByRole('button', { name: '移除文件引用 old.xlsx' })
  expect((await app.submit()).fileContext?.references).toEqual([sheet])
  const current = { ...sheet, path: 'C:/other/new.xlsx', focus: { sheet: 'S2' } }
  act(() => {
    officeFocus.setOpenFiles([{ path: current.path, format: 'xlsx' }], current.path)
    officeFocus.updateLocation(current.path, current.focus)
  })
  await app.switchToOther()
  await screen.findByRole('button', { name: '移除文件引用 new.xlsx' })
  await act(async () => release())
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一工作区草稿')
  expect(screen.queryByRole('button', { name: '移除文件引用 old.xlsx' })).toBeNull()
  expect(screen.queryByText('原工作区发送失败')).toBeNull()
  const sent = await app.submit({ workspaceId: 'other', conversationId: 'c3', text: '另一工作区草稿' })
  expect(sent.fileContext?.references).toEqual([current])
})

it('lets the new workspace send while a delayed receipt is pending and keeps the two requests independent', async () => {
  const app = mount([], true)
  const first = app.delayReply('failed')
  fireEvent.click(await screen.findByRole('button', { name: '撤回编辑' }))
  await screen.findByDisplayValue(text)
  await app.submit()
  await app.switchToOther()
  const second = app.delayReply('accepted')
  await app.submit({ workspaceId: 'other', conversationId: 'c3', text: '另一工作区草稿' })
  await act(async () => first())
  expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('另一工作区草稿')
  await act(async () => second())
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('')
})
