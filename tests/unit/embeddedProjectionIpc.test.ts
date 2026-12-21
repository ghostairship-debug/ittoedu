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
  const office = ipc.listeners.get(IPC_CHANNELS.requestRenderOffice)!
  const request = { snapshot: {}, view: { format: 'docx' } }
  await office({}, 'early', request)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderOfficeResult, 'early', false, expect.any(String))
  let finish!: (html: string) => void
  const preview = vi.fn(async () => '<article></article>')
    .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
  const remove = api.onRequestRenderOffice!(preview)
  const first = office({}, 'word', request)
  expect(preview).toHaveBeenCalledWith(request)
  const deck = { snapshot: {}, view: { format: 'pptx', slidePart: 'ppt/slides/slide1.xml' } }
  await office({}, 'deck', deck)
  expect(preview).toHaveBeenLastCalledWith(deck)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderOfficeResult, 'deck', true, '<article></article>')
  finish('<p>通知</p>')
  await first
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderOfficeResult, 'word', true, '<p>通知</p>')
  preview.mockRejectedValueOnce(new Error('原件读取失败'))
  await office({}, 'bad', request)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderOfficeResult, 'bad', false, '原件读取失败')
  remove()
  await office({}, 'late', request)
  expect(ipc.send).toHaveBeenLastCalledWith(IPC_CHANNELS.renderOfficeResult, 'late', false, expect.any(String))
  expect(preview).toHaveBeenCalledTimes(3)
})
