// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionDesktopAPI, ExecutionSendInput } from '../../src/shared/workbench/executionDesktop'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import { emptyExecutionProjection } from '../../src/shared/workbench/executionEvents'
import { GlxWorkspace } from '../../src/renderer/glx/GlxWorkspace'
import type { LessonDocumentEditorHandle } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import { captureDocumentReference, captureSelection, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { sceneTarget } from '../helpers/g20NamedSelectionFixture'

afterEach(() => { cleanup(); workbenchSelection.closeDocument('doc'); localStorage.clear(); vi.unstubAllGlobals() })

function selectedDocument(): DocumentSnapshot {
  const blocks = ['caption', 'picture', 'sibling'].map((id, index) => ({ id, pageId: 'start',
    path: id === 'picture' ? 'picture.svg' : id + '.html',
    frame: { x: 100 + index * 320, y: 100, w: 220, h: 150, z: index } }))
  const model = createGlxModel({ title: '选中原件', files: {
    'page.html': Buffer.from('<h1>首页</h1>'), 'caption.html': Buffer.from('<p>原文</p>'), 'sibling.html': Buffer.from('<p>旁文</p>'),
    'picture.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle cx="25" cy="25" r="20"/></svg>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })),
  } })
  return { documentId: 'doc', epoch: 'epoch', revision: 1, model, dirty: true, saving: false, recoverable: true,
    binding: { kind: 'untitled', suggestedName: '选中原件.glx' }, undoDepth: 0, redoDepth: 0 }
}

it.each(['caption', 'picture'])('sends the selected GLX %s block, retaining it through focus changes and late reads', async selected => {
  const snapshot = selectedDocument(), { documentId } = snapshot
  const workspace = { workspaceId: 'workspace', rootPath: 'C:/workspace', managed: false,
    authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }
  let conversation: ConversationRecord = { workspaceId: workspace.workspaceId, conversationId: 'conversation', title: '选中内容',
    messages: [], attachmentIds: [], runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] },
    inputDraft: '', inputAttachments: [], frozenContextRefs: [], revision: 1, createdAt: 1, updatedAt: 1 }
  const send = vi.fn(async (input: ExecutionSendInput) => ({
    conversation: { ...conversation, revision: conversation.revision + 1, inputDraft: '' },
    submission: { ...input, state: 'queued', model: { provider: 'fixture', model: 'fixture-model', accountId: 'account', billing: 'token-plan' },
      createdAt: 1, updatedAt: 1 },
  }))
  const execution = {
    workspace: async () => ({ workspace, conversations: [structuredClone(conversation)] }),
    conversation: async () => structuredClone(conversation),
    draft: async (input: Parameters<ExecutionDesktopAPI['draft']>[0]) => {
      conversation = { ...conversation, revision: conversation.revision + 1, inputDraft: input.text,
        frozenContextRefs: input.documents.map((item, index) => ({ contextRefId: 'ref-' + index, documentId, epoch: item.epoch,
          revision: item.revision, writeScope: item.writable, selection: item.selection })) }
      return structuredClone(conversation)
    },
    send, submissions: async () => [], run: async () => null,
    events: async () => ({ events: [], cursor: 0, hasMore: false }), timeline: async () => emptyExecutionProjection('conversation'),
    edits: async () => [], subscribe: () => () => {}, subscribeEdits: () => () => {},
  } as unknown as ExecutionDesktopAPI
  const settings = {
    read: async () => ({ secureStorageAvailable: true, modelFavorites: [], connections: [{ connection: {
      id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'account',
      auth: { kind: 'api-key', credentialRef: 'private' }, billing: { kind: 'token-plan' }, capabilities: {} }, hasCredential: true, revoked: false }],
      profile: { revision: 1, updatedAt: '2026-10-03T00:00:00.000Z', roles: {
        conversation: { connectionId: 'fixture', model: 'fixture-model' }, vision: null, imageGenerate: null, imageEdit: null } } }),
    knownModels: async () => [],
  } as unknown as ExecutionSettingsAPI
  const api = { read: async () => snapshot, subscribe: () => () => {} } as unknown as DocumentHostAPI
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('desktopAPI', { documents: api, execution, executionSettings: settings, glx: async () => 'about:blank' })
  const ref = createRef<LessonDocumentEditorHandle>()
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const prepare = vi.fn(async () => { await gate; return true })
  const capture = async (writable: boolean) => {
    const editor = ref.current, current = editor?.session.committedDocument
    return current ? [{ ...captureDocumentReference(current, writable), glxSelection: editor?.glxSelection?.() }] : []
  }
  const view = render(<>
    <GlxWorkspace ref={ref} active documentId={documentId} api={api} onDirtyChange={() => {}} />
    <ExecutionAssistant root={workspace.rootPath} api={execution} settingsAPI={settings} captureDocuments={capture} prepareSend={prepare} />
  </>)
  const canvas = await screen.findByRole('region', { name: '自由画布' })
  canvas.setPointerCapture = vi.fn()
  const select = (id: string) => {
    const block = canvas.querySelector('[data-block-id="' + id + '"]')!
    fireEvent.pointerDown(block, { pointerId: 3, button: 0, clientX: 12, clientY: 12 })
    fireEvent.pointerUp(canvas, { pointerId: 3, button: 0, clientX: 12, clientY: 12 })
    expect(ref.current?.glxSelection?.()?.blockIds).toEqual([id])
  }
  select(selected)
  await screen.findByRole('button', { name: /固定 .*所选内容块/ })
  fireEvent.change(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { target: { value: '只改所选内容' } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce())
  select('sibling')
  await act(async () => { resume() })
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  const submitted = send.mock.calls[0][0].documents
  const block = submitted.find(doc => doc.glxSelection?.blockIds.length)
  expect(block).toMatchObject({ documentId, glxSelection: { pageId: 'start', blockIds: [selected] },
    selection: [sceneTarget(selected)], writable: [{ kind: 'document' }, sceneTarget(selected)] })
  expect(JSON.stringify(submitted)).not.toContain('sibling')
  expect(ref.current?.glxSelection?.()?.blockIds).toEqual(['sibling'])
  view.unmount()
})

it('keeps a later manual GLX focus when an older read finishes after it', async () => {
  const current = selectedDocument(), { documentId } = current
  let finish!: (snapshot: DocumentSnapshot) => void
  vi.stubGlobal('desktopAPI', { documents: { read: () => new Promise<typeof current>(resolve => { finish = resolve }) } })
  const late = workbenchSelection.observe(documentId, current.revision,
    value => captureSelection(value, [sceneTarget('sibling')], '另一张图片'))
  const caption = captureSelection(current, [sceneTarget('caption')], '标题')
  workbenchSelection.setManual(documentId, caption)
  finish(current)
  await late
  expect(workbenchSelection.getManual(documentId)?.targets).toEqual(caption.targets)
  workbenchSelection.closeDocument(documentId)
})
