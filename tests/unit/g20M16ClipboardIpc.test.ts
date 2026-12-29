// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  install: vi.fn(),
  save: vi.fn(async (): Promise<{ canceled: boolean; filePath?: string }> => ({ canceled: true })),
  registry: { get: vi.fn() },
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'D:/test', getAppPath: () => 'D:/test' },
  dialog: { showSaveDialog: state.save },
  ipcMain: {
    removeHandler: (channel: string) => state.handlers.delete(channel),
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => state.handlers.set(channel, handler),
    on: vi.fn(), removeListener: vi.fn(), removeAllListeners: vi.fn(),
  },
}))
vi.mock('../../src/main/workbench/workbenchToolServices', () => ({ installWorkbenchToolServices: state.install, buildWorkbenchDocumentExport: vi.fn(),
  setWorkbenchHtmlPreview: vi.fn(), releaseWorkbenchHtmlDocument: vi.fn(), disposeWorkbenchExportPort: vi.fn(), acceptWorkbenchExportBuildReply: vi.fn(), workbenchImageService: vi.fn(), workbenchImageSelection: vi.fn() }))
vi.mock('../../src/main/workbench/execution/ExecutionDesktopService', () => ({ executionDesktopService: () => new Promise(() => {}) }))
vi.mock('../../src/main/workbench/workspaceFilesDesktopService', () => ({ subscribeWorkspaceFilesChanges: () => new Promise(() => {}),
  attachHtmlPreviewHost: () => new Promise(() => {}), operateWorkspaceFiles: vi.fn() }))
vi.mock('../../src/main/protocols', () => ({ setHtmlPreviewProtocolHandler: vi.fn() }))
vi.mock('../../src/main/workbench/documentHost', () => ({ documentHost: () => ({ registry: state.registry, setEventSink: vi.fn(), setDocumentInputPreparer: vi.fn(), setSpatialViewportPreparer: vi.fn(), setOfficeRenderer: vi.fn(), setDesignRenderer: vi.fn(), setMediaCopyPreparer: vi.fn(),
  artifacts: { subscribeBindings: () => () => undefined },
  subscribeSaves: () => () => undefined,
  subscribeEvents: () => () => undefined, subscribeClosed: () => () => undefined, tools: { configureDynamicContentServices: vi.fn() } }) }))
vi.mock('../../src/main/diagnosticLog', () => ({ diagnosticLog: { append: vi.fn() }, exportDiagnosticReport: vi.fn() }))
vi.mock('../../src/main/workbench/images/ImageResultsDesktopService', () => ({ ImageResultsDesktopService: class {} }))
vi.mock('../../src/main/previewNetworkPolicy', () => ({ mainPreviewNetworkPolicy: {} }))

import { registerIpcHandlers, unregisterIpcHandlers } from '../../src/main/ipc'
import { IPC_CHANNELS } from '../../src/shared/ipcTypes'
import path from 'node:path'

function fixture() {
  const frame = { detached: false, processId: 1, frameToken: 'main', url: 'http://localhost:5173/' }
  const sender = {
    mainFrame: frame,
    isFocused: vi.fn(() => true),
    cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), pasteAndMatchStyle: vi.fn(),
    executeJavaScript: vi.fn(async () => undefined),
  }
  const window = { isDestroyed: () => false, isFocused: vi.fn(() => true), webContents: Object.assign(sender, { id: 1, once: vi.fn() }) }
  const event = { sender, senderFrame: frame }
  registerIpcHandlers({ getMainWindow: () => window as never, getRendererEntryUrl: () => frame.url, appState: {} as never })
  const handle = state.handlers.get(IPC_CHANNELS.editorClipboard)!
  return { sender, window, event, handle }
}

beforeEach(() => { unregisterIpcHandlers(); state.handlers.clear() })

it('CA237 a valid long course title reaches the existing filename/save owner through IPC', async () => {
  const { event } = fixture(), suggestedName = '长标题'.repeat(60)
  const binding = { kind: 'file', path: path.resolve(suggestedName + '.glx') }
  const drain = async () => ({ binding, revision: 1, epoch: 'current' })
  state.registry.get.mockReturnValue({ glx: {}, drain, drainIdentity: drain })
  const result = await state.handlers.get(IPC_CHANNELS.glx)!(event, {
    type: 'deliver', documentId: 'project', epoch: 'current', baseRevision: 1, request: { type: 'project', passphrase: null },
  })
  expect(result).toEqual({ ok: true, value: null })
  expect(state.save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ defaultPath: binding.path }))
})

it('keeps the GLX revision conflict visible when the document changes in the export dialog', async () => {
  const { event } = fixture(), model = createGlxModel({ title: '课堂' })
  let revision = 1
  state.registry.get.mockReturnValue({ glx: {}, drain: async () => ({ documentId: 'project', epoch: 'current', revision, model,
    binding: { kind: 'file', path: path.resolve('课堂.glx') } }) })
  state.save.mockImplementationOnce(async () => { revision++; return { canceled: false, filePath: path.resolve('课堂.html') } })
  const result = await state.handlers.get(IPC_CHANNELS.glx)!(event, {
    type: 'deliver', documentId: 'project', epoch: 'current', baseRevision: 1, request: { type: 'reader', profile: 'safe' },
  })
  expect(result).toMatchObject({ ok: false, error: { title: '导出未完成', message: '当前工程已变化，请重新选择导出内容。' } })
})

it.each([
  ['cut', 'cut'], ['copy', 'copy'], ['paste', 'paste'], ['paste-plain', 'pasteAndMatchStyle'],
] as const)('dispatches %s only to the initiating main webContents', async (command, method) => {
  const { sender, event, handle } = fixture()
  expect(await handle(event, command)).toEqual({ ok: true, value: undefined })
  expect(sender[method]).toHaveBeenCalledOnce()
  expect(sender.cut.mock.calls.length + sender.copy.mock.calls.length + sender.paste.mock.calls.length + sender.pasteAndMatchStyle.mock.calls.length).toBe(1)
})

it('rejects unknown commands and extra arguments through the IPC envelope', async () => {
  const { sender, event, handle } = fixture()
  expect((await handle(event, 'read') as { ok: boolean }).ok).toBe(false)
  expect((await handle(event, 'copy', 'extra') as { ok: boolean }).ok).toBe(false)
  expect(sender.copy).not.toHaveBeenCalled()
})

it('rejects stale course clipboard envelopes without dispatching native edits', async () => {
  const { sender, event, handle } = fixture()
  expect((await handle(event, { command: 'cut', requestId: 'stale' }) as { ok: boolean }).ok).toBe(false)
  expect(sender.executeJavaScript).not.toHaveBeenCalled()
  expect(sender.cut).not.toHaveBeenCalled()
  expect((await handle(event, { command: 'paste', requestId: 'unsupported' }) as { ok: boolean }).ok).toBe(false)
})

it('rejects unfocused windows, foreign senders and subframes', async () => {
  const { sender, window, event, handle } = fixture()
  window.isFocused.mockReturnValue(false)
  expect((await handle(event, 'copy') as { ok: boolean }).ok).toBe(false)
  expect((await handle(event, { command: 'copy', requestId: 'original' }) as { ok: boolean }).ok).toBe(false)
  window.isFocused.mockReturnValue(true)
  sender.isFocused.mockReturnValue(false)
  expect((await handle(event, 'copy') as { ok: boolean }).ok).toBe(false)
  sender.isFocused.mockReturnValue(true)
  expect((await handle({ ...event, sender: { ...sender } }, 'copy') as { ok: boolean }).ok).toBe(false)
  expect((await handle({ ...event, senderFrame: { ...event.senderFrame, frameToken: 'child' } }, 'copy') as { ok: boolean }).ok).toBe(false)
  expect(sender.copy).not.toHaveBeenCalled()
})
