import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import * as preview from '../../src/renderer/documentFiles/html/htmlRegionTargets'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import type { AcpHostSnapshot } from '../../src/shared/workbench/acp'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import { executionDesktopRequestSchema, type ExecutionDesktopAPI, type ExecutionDocumentReference,
  type ExecutionSendInput } from '../../src/shared/workbench/executionDesktop'
import type { ExecutionSettingsView } from '../../src/shared/workbench/executionSettings'
import type { ExecutionSettingsAPI } from '../../src/shared/workbench/executionSettingsDesktop'
import { regionFrameRequestSchema, type RegionFrameRequest } from '../../src/shared/workbench/visualRegion'
import type { CaptureObservationInput } from '../../src/shared/ipcTypes'

const root = 'C:/workspace'
const page = { documentId: 'page', epoch: 'open-1', revision: 7 }
const viewport = { width: 640, height: 360 }
const png = 'data:image/png;base64,iVBORw0KGgo='
const button = (name: string) => screen.getByRole('button', { name })
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const restore: (() => void)[] = []
afterEach(() => {
  cleanup()
  officeFocus.setOpenFiles([], null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const undo of restore.splice(0)) undo()
  localStorage.clear()
  sessionStorage.clear()
})

function settings(connected = false) {
  const view: ExecutionSettingsView = {
    secureStorageAvailable: true, modelFavorites: [],
    connections: connected ? [{ hasCredential: true, revoked: false, connection: {
      id: 'local', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid',
      accountId: 'test', auth: { kind: 'api-key', credentialRef: 'test' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'unknown', vision: 'supported', stream: 'unknown', reasoning: 'unknown' },
    } }] : [],
    profile: { revision: 1, updatedAt: '2026-12-31T00:00:00Z', roles: {
      conversation: connected ? { connectionId: 'local', model: '内置测试模型' } : null,
      imageGenerate: null, imageEdit: null, vision: null,
    } },
  }
  return { read: vi.fn(async () => view) } as unknown as ExecutionSettingsAPI
}

function assistant(desktop = {}, documents: ExecutionDocumentReference[] = []) {
  let conversation: ConversationRecord = {
    workspaceId: 'workspace', conversationId: 'chat', title: '动画修改', messages: [], attachmentIds: [],
    runIndex: { builtinRunIds: [], externalRunIds: [], externalPortIds: [] },
    inputDraft: '', inputAttachments: [], frozenContextRefs: [], revision: 1, createdAt: 1, updatedAt: 1,
  }
  let snapshot: AcpHostSnapshot = {
    selectedAgentId: 'builtin', phase: 'idle', configuration: [], authenticationMethods: [], pendingPermissions: [],
    segments: [], nativeDiskAccess: true, agents: [{ id: 'codex', name: 'Codex', readiness: 'ready',
      nativeInstalled: true, adapterInstalled: true, documentationUrl: 'https://example.test', nativeLoginHint: 'codex login' }],
  }
  const prepareSend = vi.fn(async () => true)
  const draft = vi.fn(async (input: Parameters<ExecutionDesktopAPI['draft']>[0]) => {
    conversation = { ...conversation, inputDraft: input.text, inputAttachments: input.attachments ?? [],
      revision: conversation.revision + 1, draftTarget: input.draftTarget }
    return conversation
  })
  // Match preload's send envelope, including strict validation of nested attachment references.
  const executionDesktop = vi.fn(async (request: ExecutionSendInput & { type: 'send' }) => {
    executionDesktopRequestSchema.parse(request)
    conversation = { ...conversation, inputDraft: '', inputAttachments: [], revision: conversation.revision + 1 }
    return { conversation, submission: { ...request, mode: request.mode ?? 'queue', state: 'accepted' as const,
      attachments: request.attachments ?? [], createdAt: 2, updatedAt: 2,
      model: { provider: 'fixture', model: 'test', accountId: 'test', billing: 'unknown' } } }
  })
  const sendAcp = vi.fn(async (input: Parameters<NonNullable<ExecutionDesktopAPI['sendAcp']>>[0]) => {
    conversation = { ...conversation, revision: conversation.revision + 1, inputDraft: '',
      messages: [{ messageId: input.submissionId, role: 'user', text: input.text, attachmentIds: [], createdAt: 3 }] }
    return { snapshot, conversation }
  })
  const execution = {
    workspace: async () => ({ workspace: { workspaceId: 'workspace', rootPath: root, managed: false,
      authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }, conversations: [conversation] }),
    conversation: async () => conversation, conversations: async () => [conversation], draft,
    submissions: async () => [], submission: async () => null, edits: async () => [],
    events: async () => ({ events: [], cursor: 0, hasMore: false }), subscribe: () => () => {},
    subscribeEdits: () => () => {}, send: input => executionDesktop({ type: 'send', ...input }),
    acp: async input => {
      if (input.action === 'select') snapshot = { ...snapshot, selectedAgentId: input.agentId,
        phase: input.agentId === 'builtin' ? 'idle' : 'ready' }
      return { snapshot, conversation }
    }, sendAcp,
  } satisfies Partial<ExecutionDesktopAPI>
  vi.stubGlobal('desktopAPI', { ...desktop, execution })
  const captureDocuments = async () => documents
  const view = (connected = false) => <ExecutionAssistant root={root} settingsAPI={settings(connected)}
    captureDocuments={captureDocuments} prepareSend={prepareSend} />
  const { rerender } = render(view())
  return { executionDesktop, sendAcp, prepareSend, draft, connect: () => rerender(view(true)) }
}

async function chooseCodex() {
  const select = await screen.findByRole('combobox', { name: '执行器' })
  await waitFor(() => expect(select).toBeEnabled())
  expect(select).toHaveDisplayValue('果铃内置 AI')
  expect(within(select).getAllByRole('option').map(option => option.getAttribute('value'))).toEqual(['raw-model', 'codex-cli'])
  change(select, 'codex-cli')
  expect(select).toHaveDisplayValue('Codex CLI（工作流受控）')
  return select
}

it('桌面端仅暴露已就绪受控执行器，无内置连接也能走受控 Codex，切回内置后恢复连接检查，原生 ACP 独立发送', async () => {
  const { executionDesktop, sendAcp, prepareSend, connect } = assistant()
  const select = await chooseCodex()
  const input = screen.getByRole('textbox', { name: '给果铃AI发消息' })
  expect(screen.queryByText(/尚未连接对话模型|未配置对话模型|连接模型后即可开始对话/)).toBeNull()
  change(input, '修改动画 codex-cli')
  expect(button('发送')).toBeEnabled()
  fireEvent.click(button('发送'))
  await waitFor(() => expect(input).toHaveValue(''))
  expect(executionDesktop).toHaveBeenLastCalledWith(expect.objectContaining({
    type: 'send', mode: 'queue', text: '修改动画 codex-cli', brainExecutor: { kind: 'codex-cli', openAgentExecutor: 'codex-cli' },
  }))
  expect(select).toHaveValue('codex-cli')
  expect(sendAcp).not.toHaveBeenCalled()
  expect(prepareSend).toHaveBeenCalledTimes(1)
  change(select, 'raw-model')
  change(input, '用内置模型继续')
  fireEvent.click(button('发送'))
  await screen.findByText(/尚未配置可用的对话模型/)
  expect(executionDesktop).toHaveBeenCalledTimes(1)
  expect(input).toHaveValue('用内置模型继续')
  connect()
  await screen.findByText('内置测试模型')
  fireEvent.click(button('发送'))
  await waitFor(() => expect(input).toHaveValue(''))
  expect(executionDesktop).toHaveBeenCalledTimes(2)
  expect(executionDesktop.mock.calls[1][0]).not.toHaveProperty('brainExecutor')
  expect(executionDesktop.mock.calls[1][0].disclosedSettings?.roles.conversation?.model).toBe('内置测试模型')
  fireEvent.click(button('选择 Agent'))
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Codex/ }))
  await waitFor(() => expect(select).not.toBeInTheDocument())
  change(input, '外部会话')
  fireEvent.click(button('发送'))
  await waitFor(() => expect(sendAcp).toHaveBeenCalledOnce())
  expect(executionDesktop).toHaveBeenCalledTimes(2)
})

// jsdom lacks modal dialogs, layout, image decoding and canvas encoding.
function polyfill(target: object, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(target, name)
  Object.defineProperty(target, name, { configurable: true, value })
  restore.push(() => previous ? Object.defineProperty(target, name, previous) : Reflect.deleteProperty(target, name))
}

function htmlAssistant() {
  polyfill(HTMLDialogElement.prototype, 'showModal', function (this: HTMLDialogElement) { this.open = true })
  polyfill(HTMLDialogElement.prototype, 'close', function (this: HTMLDialogElement) { this.open = false })
  polyfill(URL, 'createObjectURL', () => 'blob:preview')
  polyfill(URL, 'revokeObjectURL', vi.fn())
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const path = root + '/小船.html'
  officeFocus.setOpenFiles([{ path, name: '小船.html', format: 'html', ...page }], path)
  const { container } = render(<div className="lesson-workspace-workbench"><div className="lesson-file-tab">
    <div className="html-preview-pane__body"><iframe title="HTML 预览" data-document-id={page.documentId}
      data-revision={page.revision} data-epoch={page.epoch} data-linked-source-version="script-2" /></div>
  </div></div>)
  const frame = screen.getByTitle('HTML 预览')
  Object.defineProperties(frame, { clientWidth: { value: viewport.width }, clientHeight: { value: viewport.height } })
  for (const el of container.querySelectorAll('div, iframe'))
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 60, viewport.width, viewport.height))
  const sampleRegionFrames = vi.fn(async (request: RegionFrameRequest) => {
    regionFrameRequestSchema.parse(request)
    return { frames: request.seconds.map(seconds => ({ seconds, url: png })), warnings: [], linkedSourceVersion: 'script-2' }
  })
  const captureAuthoringObservation = vi.fn(async (_bounds: CaptureObservationInput) => ({ dataUrl: png, capturedAt: Date.now(), ...viewport }))
  const images: string[] = []
  const receive = vi.fn(async () => {
    const id = crypto.randomUUID()
    images.push(id)
    return { id, representations: [{ kind: 'image', id: 'picture' }] }
  })
  const fixture = assistant({
    documents: { read: async () => ({ ...page, binding: { kind: 'file', path },
      model: { kind: 'text', source: '<canvas data-video-stage data-duration="10"></canvas>' } }) },
    sampleRegionFrames, captureAuthoringObservation, attachments: { receive,
      readRepresentation: async () => ({ bytes: new Uint8Array([1]), representation: { mediaType: 'image/png' } }) },
  }, [{ ...page, writable: [{ kind: 'document' }] }])
  return { ...fixture, images, sampleRegionFrames, captureAuthoringObservation }
}

function canvasFixture() {
  const drawImage = vi.fn()
  vi.stubGlobal('Image', class { naturalWidth = 640; naturalHeight = 360; decode = async () => {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, clearRect: vi.fn(), drawImage, translate: vi.fn(), fillRect: vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4).fill(255) }),
    } as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done =>
    done(new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)])))
  return drawImage
}

it('拖移像素框保留原截图和时刻，可重置，确认只加入草稿，由用户回车提交', async () => {
  const { draft, executionDesktop, prepareSend } = htmlAssistant()
  const current = preview.htmlPreviewSource
  vi.spyOn(preview, 'htmlPreviewSource').mockImplementation(frame => ({ ...current(frame)!,
    film: { duration: 15, position: 3.25, playing: false, ...viewport, fps: 24, renderMode: 'absolute', assetsReady: true } }))
  canvasFixture()
  await chooseCodex()
  fireEvent.click(button('选区'))
  const area = await screen.findByLabelText('在画面上拖动选择区域')
  vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 60, 640, 360))
  polyfill(area, 'setPointerCapture', vi.fn())
  const drag = (x: number, y: number, endX: number, endY: number) => {
    fireEvent.pointerDown(area, { pointerId: 1, button: 0, clientX: x, clientY: y })
    fireEvent.pointerMove(area, { pointerId: 1, clientX: endX, clientY: endY })
    fireEvent.pointerUp(area, { pointerId: 1, clientX: endX, clientY: endY })
  }
  drag(80, 100, 200, 180)
  drag(90, 110, 160, 190)
  expect(area.querySelector('[data-moved=true]')).toBeTruthy()
  fireEvent.click(button('重置目标'))
  expect(area.querySelector('[data-moved=true]')).toBeNull()
  drag(90, 110, 160, 190)
  fireEvent.click(button('引用截图'))
  const region = { time: 3.25, crop: { x: 60, y: 40, width: 120, height: 80 }, moveTarget: { x: 130, y: 120, dx: 70, dy: 80 } }
  await waitFor(() => expect(draft.mock.calls.at(-1)?.[0].attachments?.[0].region).toMatchObject(region))
  expect(prepareSend).not.toHaveBeenCalled()
  expect(executionDesktop).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByRole('textbox', { name: '给果铃AI发消息' }), { key: 'Enter', code: 'Enter' })
  await waitFor(() => expect(executionDesktop).toHaveBeenCalledOnce())
  expect(executionDesktopRequestSchema.parse(executionDesktop.mock.calls[0][0])).toMatchObject({
    type: 'send', documents: [page], attachments: [{ region }] })
})

it('普通框选仍可撤销重做，复演沿用选区相对网页的偏移和遮罩', async () => {
  const { draft, sampleRegionFrames, images } = htmlAssistant()
  const drawImage = canvasFixture()
  await chooseCodex()
  fireEvent.click(button('选区'))
  const area = await screen.findByLabelText('在画面上拖动选择区域')
  vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 60, 640, 360))
  polyfill(area, 'setPointerCapture', vi.fn())
  fireEvent.pointerDown(area, { pointerId: 1, button: 0, clientX: 80, clientY: 100 })
  fireEvent.pointerUp(area, { pointerId: 1, button: 0, clientX: 400, clientY: 280 })
  fireEvent.click(button('撤销上一笔'))
  expect(screen.queryByRole('button', { name: '引用截图' })).toBeNull()
  fireEvent.click(button('重做上一笔'))
  fireEvent.click(button('引用截图'))
  await waitFor(() => expect(draft.mock.calls.at(-1)?.[0].attachments?.[0].region).toMatchObject({
    crop: { x: 60, y: 40, width: 320, height: 180 }, replayView: { viewport, box: { x: 0, y: 0, ...viewport } },
  }))
  fireEvent.click(button('标绘 ①'))
  fireEvent.click(await screen.findByText('补充时段对照'))
  await waitFor(() => expect(button('加入对照')).toBeEnabled())
  fireEvent.click(button('加入对照'))
  await waitFor(() => expect(draft.mock.calls.at(-1)?.[0].attachments?.[0]).toMatchObject({
    attachmentId: images[0], region: { comparison: { source: 'playback',
      frames: [{ seconds: 0, attachmentId: images[1] }, { seconds: 1, attachmentId: images[2] }] } },
  }))
  expect(sampleRegionFrames.mock.calls[0][0]).toMatchObject({ ...page, seconds: [0, 1], viewport })
  // The decoded base in this fixture is twice the dimensions of the crop.
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), -120, -80, 1280, 720)
  expect(drawImage).toHaveBeenLastCalledWith(expect.anything(), 0, 0)
})

it('在打开的 HTML 中按时段引用，局部复演替换对照帧，直接发送时合成最后一笔并保留原图', async () => {
  const { sampleRegionFrames, images, draft, prepareSend, executionDesktop } = htmlAssistant()
  await chooseCodex()
  fireEvent.click(button('选择选区工具'))
  fireEvent.click(screen.getByRole('menuitem', { name: '按时间引用' }))
  await screen.findByText('片长未知，可填至 3600 秒')
  expect(screen.queryByText(/25 帧/)).toBeNull()
  fireEvent.click(button('时段'))
  change(screen.getByLabelText(/终点/), '4')
  change(screen.getByLabelText(/起点/), '2')
  fireEvent.click(button('加入输入框'))
  await screen.findByText('2 图')
  expect(sampleRegionFrames).toHaveBeenCalledWith(expect.objectContaining({
    ...page, viewport, linkedSourceVersion: 'script-2', seconds: [2, 4], wholeFrame: true,
  }))
  await waitFor(() => expect(draft.mock.calls.at(-1)?.[0].attachments?.[0]).toMatchObject({
    attachmentId: images[1], region: { playbackSeconds: 2, replayView: { epoch: page.epoch, viewport, linkedSourceVersion: 'script-2' },
      comparison: { source: 'playback', start: 2, end: 4, frames: [{ seconds: 4, attachmentId: images[0] }] } },
  }))
  const drawImage = canvasFixture()
  fireEvent.click(button('标绘 ①'))
  const preview = within(screen.getByRole('dialog', { name: '回看选区' }))
  const ink = await preview.findByLabelText('选区笔迹')
  fireEvent.click(preview.getByText('调整复演时段'))
  change(preview.getByLabelText(/终点/), '6')
  fireEvent.click(button('更新对照'))
  await preview.findByText('复演 · 6 秒')
  expect(sampleRegionFrames).toHaveBeenCalledTimes(2)
  expect(sampleRegionFrames.mock.calls[1][0]).toMatchObject({ ...page, viewport, seconds: [2, 6], linkedSourceVersion: 'script-2' })
  expect(sampleRegionFrames.mock.calls[1][0]).not.toHaveProperty('wholeFrame')
  expect(drawImage).toHaveBeenCalledTimes(4)
  const image = preview.getByAltText('选中画面')
  Object.defineProperties(image, { naturalWidth: { value: 640 }, naturalHeight: { value: 360 } })
  vi.spyOn(ink, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 360))
  polyfill(ink, 'setPointerCapture', vi.fn())
  fireEvent.pointerDown(ink, { pointerId: 1, button: 0, clientX: 10, clientY: 20 })
  fireEvent.pointerUp(ink, { pointerId: 1, button: 0, clientX: 50, clientY: 60 })
  expect(ink.querySelector('path')).toBeTruthy()
  fireEvent.click(button('发送'))
  await waitFor(() => expect(executionDesktop).toHaveBeenCalledOnce())
  expect(prepareSend).toHaveBeenCalledOnce()
  expect(images).toHaveLength(5)
  const sent = executionDesktop.mock.calls[0][0]
  expect(executionDesktopRequestSchema.parse(sent)).toMatchObject({ type: 'send', brainExecutor: { kind: 'codex-cli' },
    documents: [page], attachments: [{ attachmentId: images[4], drawing: { attachmentId: images[1], layers: { items: [{ kind: 'ink' }] } },
      region: { annotated: true, replayView: { viewport }, comparison: { start: 2, end: 6,
        frames: [{ seconds: 2, attachmentId: images[2] }, { seconds: 6, attachmentId: images[3] }] } } }] })
})

it('记录现场试播，只截可见网页，停止回看后可将片段加入草稿', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const { captureAuthoringObservation, sampleRegionFrames, draft } = htmlAssistant()
  await chooseCodex()
  fireEvent.click(button('选择选区工具'))
  fireEvent.click(screen.getByRole('menuitem', { name: '记录试播' }))
  await screen.findByRole('group', { name: '正在记录试播' })
  await waitFor(() => expect(captureAuthoringObservation.mock.calls.length).toBeGreaterThanOrEqual(3))
  expect(captureAuthoringObservation.mock.calls[1][0]).toEqual({ x: 20, y: 60, ...viewport })
  fireEvent.click(button('停止并回看'))
  fireEvent.click(button('选择片段'))
  fireEvent.click(button('引用片段'))
  await waitFor(() => expect(draft.mock.calls.at(-1)?.[0].attachments?.[0].region).toMatchObject({
    documentId: 'page', revision: 7, trialSeconds: expect.any(Number),
    comparison: { source: 'trial', frames: expect.arrayContaining([expect.objectContaining({ attachmentId: expect.any(String) })]) },
  }))
  expect(sampleRegionFrames).not.toHaveBeenCalled()
  expect(document.body).not.toHaveClass('trial-recording')
})
