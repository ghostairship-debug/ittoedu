// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { IPC_CHANNELS, type DesktopAPI } from '../../src/shared/ipcTypes'

const ipc = vi.hoisted(() => ({
  expose: vi.fn(), send: vi.fn(),
  listeners: new Map<string, (event: unknown, id: string, input: unknown) => Promise<void>>(),
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: ipc.expose }, webUtils: {},
  ipcRenderer: { on: ipc.listeners.set.bind(ipc.listeners), send: ipc.send },
}))
import '../../src/preload/index'

it('renders only the requested embedded source and always answers Main across editor mounts', async () => {
  const api = ipc.expose.mock.calls.find(([name]) => name === 'desktopAPI')![1] as DesktopAPI
  const design = ipc.listeners.get(IPC_CHANNELS.requestRenderDesign)!
  const office = ipc.listeners.get(IPC_CHANNELS.requestRenderOffice)!
  const bytes = new TextEncoder().encode('{"layers":[]}')
  await design({}, 'early', bytes)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderDesignResult, 'early', false, expect.any(String))

  let finish!: (html: string) => void
  const draw = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
  const preview = vi.fn(async () => '<article></article>')
  const removeOffice = api.onRequestRenderOffice!(preview)
  const removeDesign = api.onRequestRenderDesign!(draw)
  // One workbook operation can need both projections. Office need not wait
  // for the board to finish decoding its images.
  const pending = design({}, 'board', bytes)
  expect(draw).toHaveBeenCalledWith(bytes)
  expect(preview).not.toHaveBeenCalled()
  const request = { snapshot: {}, view: { format: 'docx' } }
  await office({}, 'word', request)
  expect(preview).toHaveBeenCalledWith(request)
  expect(draw).toHaveBeenCalledTimes(1)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderOfficeResult, 'word', true, '<article></article>')
  finish('<img>')
  await pending
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderDesignResult, 'board', true, '<img>')

  draw.mockRejectedValueOnce(new Error('图层无法绘制'))
  await design({}, 'bad', bytes)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderDesignResult, 'bad', false, '图层无法绘制')
  removeDesign()
  removeOffice()
  await design({}, 'late', bytes)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderDesignResult, 'late', false, expect.any(String))
})
