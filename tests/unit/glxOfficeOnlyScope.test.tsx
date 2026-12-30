// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createXlsx, inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { captureGlxOfficeConversation } from '../../src/renderer/documentFiles/office/glxOfficeConversation'
import { GlxOfficeEditor } from '../../src/renderer/glx/GlxOfficeEditor'
import { GlxAiDocument } from '../../src/renderer/glx/useGlxAiFocus'
import { glxFocusReferences } from '../../src/renderer/glx/glxAiFocus'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { executionDesktopRequestSchema, type ExecutionDesktopAPI, type ExecutionDocumentReference } from '../../src/shared/workbench/executionDesktop'
import { emptyExecutionProjection } from '../../src/shared/workbench/executionEvents'
import { executionFixture, settings } from '../helpers/elementCardFixture'

const path = '班级.xlsx', text = '把这个数改成 63'
const original = { path: 'project:' + path, selection: { format: 'xlsx', sheet: '原表', range: 'B2' } }

beforeEach(() => {
  const browserArray = globalThis.Uint8Array, scroll = HTMLElement.prototype.scrollIntoView
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(920)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(380)
  HTMLElement.prototype.scrollIntoView = vi.fn()
  onTestFinished(() => {
    cleanup()
    globalThis.Uint8Array = browserArray
    HTMLElement.prototype.scrollIntoView = scroll
    vi.restoreAllMocks()
    localStorage.clear()
  })
})

async function compose(mode: 'only' | 'normal' | 'legacyQueued' = 'only', startDraft = true) {
  const bytes = await createXlsx({ format: 'xlsx', operation: 'create',
    sheets: [{ name: '原表', rows: [['班级', '人数'], ['甲', 42]] }] })
  const documentId = 'lesson', epoch = 'original', revision = 1
  const model = createGlxModel({ title: '名册', files: { [path]: bytes } })
  const project = modelToProjectData(model), pageId = project.deck.pages[0].id
  const binding = { path, fileVersion: resourceContentSha256(bytes), bindingVersion: 1 }
  const inspection = inspectXlsx(new OfficePackage(bytes))
  const placement = { id: 'embedded', pageId, path, shared: true, frame: { x: 0, y: 0, w: 300, h: 150, z: 1 } }
  project.canvas.blocks.push(placement)
  vi.spyOn(workbenchSelection, 'prepare').mockResolvedValue({ documentId, epoch, revision, model } as DocumentSnapshot)
  const editor = render(<GlxAiDocument.Provider value={documentId}>
    <GlxOfficeEditor path={path} project={project} pageId={pageId} placement={placement}
      point={{ x: 0, y: 0, page: 0, cell: 'B2' }} onClose={vi.fn()} bytes={bytes} revision={revision}
      inspect={async () => ({ binding, inspection, diagnostics: [], revision })} edit={vi.fn()} />
  </GlxAiDocument.Provider>)
  expect(await screen.findByLabelText('原表!B2', {}, { timeout: 7000 })).toHaveValue('42')
  const setScope = (value: string) => fireEvent.change(screen.getByLabelText('AI 引用范围'), { target: { value } })
  const only = mode !== 'normal'
  if (only) setScope('only')
  const capture = async (): Promise<ExecutionDocumentReference[]> => {
    const focus = workbenchSelection.getGlxFocus(documentId)
    const base = { documentId, epoch, revision, writable: [{ kind: 'document' as const }] }
    return focus ? glxFocusReferences(project, base, focus, { pageId, blockIds: [placement.id] }) : [base]
  }
  const fixture = executionFixture()
  fixture.control.next = 'queued'
  const first = await fixture.api.createConversation('workspace', '原会话')
  const second = await fixture.api.createConversation('workspace', '另一会话')
  second.inputDraft = '另一条消息'
  if (mode === 'legacyQueued') {
    const documents = await capture()
    const fileContext = await captureGlxOfficeConversation(documents)!()
    expect(fileContext.officeCard).toMatchObject({ ...original, restrictToSelection: true })
    // Submissions from the earlier build have a card but no separate limit on the quote.
    fixture.submissions.push({ workspaceId: first.workspaceId, conversationId: first.conversationId,
      submissionId: '11111111-1111-4111-8111-111111111111', state: 'queued', mode: 'queue', position: 1,
      documents: documents.map(({ officeOnly: _, ...quote }) => quote), fileContext, text, attachments: [],
      model: { provider: 'fixture', model: 'fixture-model', accountId: 'account', billing: 'token-plan' },
      createdAt: 1, updatedAt: 1 })
  }
  const chats = new Map([first, second].map(chat => [chat.conversationId, chat]))
  const conversations = async () => structuredClone([...chats.values()])
  const api: ExecutionDesktopAPI = {
    ...fixture.execution, conversations,
    workspace: async root => ({ workspace: { workspaceId: 'workspace', rootPath: root!, managed: false,
      authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }, conversations: await conversations() }),
    conversation: async (_, id) => structuredClone(chats.get(id) ?? null),
    draft: async input => {
      executionDesktopRequestSchema.parse({ type: 'draft', ...input })
      const saved = await fixture.api.draft(input)
      const record = { ...saved, draftTarget: input.draftTarget, frozenContextRefs: input.documents.map(
        ({ writable, ...ref }) => ({ ...ref, writeScope: writable, contextRefId: ref.referenceId ?? ref.documentId })) }
      chats.set(input.conversationId, structuredClone(record))
      return record
    },
    timeline: async id => emptyExecutionProjection(id), edits: async () => [], subscribeEdits: () => () => {},
  }
  const view = render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settings()}
    captureDocuments={capture} prepareSend={async () => true} />)
  const ui = within(view.container)
  await ui.findByText(only ? '仅修改选区 · 原表!B2' : '原表!B2')
  const input = () => ui.getByRole('textbox', { name: '给果铃AI发消息' })
  const typeText = () => fireEvent.change(input(), { target: { value: mode === 'legacyQueued' ? '新草稿' : text } })
  if (startDraft) typeText()
  const send = fixture.api.send
  async function submit() {
    await waitFor(() => expect(ui.getByRole('button', { name: '发送' })).toBeEnabled())
    fireEvent.click(ui.getByRole('button', { name: '发送' }))
  }
  return {
    pageId, typeText, setScope,
    choose(scope: '当前页' | '全作') {
      const chip = ui.getByLabelText(/^切换引用范围：/)
      fireEvent.click(chip)
      fireEvent.click(within(chip.closest('details')!).getByRole('button', { name: scope }))
    },
    unmount: editor.unmount,
    remove: fixture.api.deleteSubmission,
    async switchChats() {
      const list = within(ui.getByRole('complementary', { name: '会话列表' }))
      fireEvent.click(list.getByRole('button', { name: '另一会话' }))
      await ui.findByDisplayValue(second.inputDraft)
      fireEvent.click(list.getByRole('button', { name: '原会话' }))
      await ui.findByDisplayValue(text)
    },
    async release() {
      setScope('file')
      fireEvent.click(await ui.findByRole('button', { name: '改用当前选择' }))
      await ui.findByText('整个文档')
    },
    async blocked() {
      await submit()
      await waitFor(() => {
        expect(send).not.toHaveBeenCalled()
        expect(ui.getByText(/仅修改选区.*无法确认/)).toBeVisible()
      })
      expect(input()).toHaveValue(text)
    },
    async request() {
      await submit()
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
      const request = send.mock.calls[0][0]
      executionDesktopRequestSchema.parse({ type: 'send', ...request })
      return request
    },
  }
}

it.each([false, true])('uses the explicitly selected GLX page in place of the restricted Excel quote (draft %s)', async started => {
  const app = await compose('only', started)
  app.choose('当前页')
  if (!started) app.typeText()
  const request = await app.request()
  expect(request.documents).toMatchObject([{ selection: [{ kind: 'course-surface', surfaceId: app.pageId }],
    glxSelection: { pageId: app.pageId, blockIds: [] } }])
  expect(request.documents[0].officeOnly).toBeUndefined()
  expect(request.fileContext?.officeCard).toBeUndefined()
})

it('allows an explicit switch from a restricted Excel quote to the whole work', async () => {
  const app = await compose()
  app.choose('全作')
  const request = await app.request()
  expect(request.documents).toMatchObject([{ displayLabel: '全作' }])
  expect(request.documents[0].selection).toBeUndefined()
  expect(request.documents[0].officeOnly).toBeUndefined()
  expect(request.fileContext?.officeCard).toBeUndefined()
})

it('does not reuse a previous whole-work choice after restricting the same Excel cell', async () => {
  const app = await compose('normal', false)
  app.choose('全作')
  app.setScope('only')
  await waitFor(() => expect(workbenchSelection.getGlxFocus('lesson')).toMatchObject({ officeOnly: original }))
  app.typeText()
  const request = await app.request()
  expect(request.documents).toMatchObject([{ officeOnly: original }])
  expect(request.fileContext?.officeCard).toMatchObject({ ...original, restrictToSelection: true })
})

it('blocks mixed quotes until the restricted cell is removed, leaving an independent pinned page', async () => {
  const app = await compose()
  fireEvent.click(screen.getByRole('button', { name: '添加' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '引用当前页' }))
  await screen.findByRole('button', { name: /移除引用 .*当前页面/ })
  await app.blocked()
  fireEvent.click(screen.getByRole('button', { name: /移除引用 .*仅修改选区/ }))
  const request = await app.request()
  expect(request.documents).toMatchObject([{ pinned: true, selection: [{ kind: 'course-surface', surfaceId: app.pageId }] }])
  expect(request.documents[0].officeOnly).toBeUndefined()
  expect(request.fileContext?.officeCard).toBeUndefined()
})

it('sends an explicitly restricted embedded Excel cell with its matching Office card after switching chats', async () => {
  const app = await compose()
  await app.switchChats()
  const request = await app.request()
  expect(request.fileContext?.officeCard).toMatchObject({ ...original, restrictToSelection: true })
  expect(request.documents).toMatchObject([{ officeOnly: original }])
})

it('blocks an old restricted quote after changing cells until the user explicitly switches to the whole workbook', async () => {
  const app = await compose()
  fireEvent.focus(screen.getByLabelText('原表!A2'))
  await app.blocked()
  await app.release()
  const request = await app.request()
  expect(request.documents[0].officeOnly).toBeUndefined()
  expect(request.fileContext?.officeCard).toMatchObject({ path: original.path, restrictToSelection: false })
})

it('does not expand a restricted draft to the project when its editor closes and the user returns to the chat', async () => {
  const app = await compose()
  app.unmount()
  await app.switchChats()
  await app.blocked()
})

it('keeps the normal embedded Excel selection usable without an edit restriction', async () => {
  const request = await (await compose('normal')).request()
  expect(request.documents[0].officeOnly).toBeUndefined()
  expect(request.fileContext?.officeCard).toMatchObject({ ...original, restrictToSelection: false })
})

it('keeps the draft on cancel and restores the original cell from an older queued Office card on withdrawal', async () => {
  const app = await compose('legacyQueued')
  fireEvent.focus(screen.getByLabelText('原表!A2'))
  const withdraw = await screen.findByRole('button', { name: '撤回编辑' })
  fireEvent.click(withdraw)
  fireEvent.click(await screen.findByRole('button', { name: '保留当前输入' }))
  expect(app.remove).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue('新草稿')
  fireEvent.click(withdraw)
  fireEvent.click(await screen.findByRole('button', { name: '撤回并替换' }))
  await screen.findByDisplayValue(text)
  expect(app.remove).toHaveBeenCalledTimes(1)
  await app.blocked()
  fireEvent.focus(screen.getByLabelText('原表!B2'))
  const request = await app.request()
  expect(request.documents).toMatchObject([{ officeOnly: original }])
  expect(request.fileContext?.officeCard).toMatchObject({ ...original, restrictToSelection: true })
})
