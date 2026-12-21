// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { mountGlxWorkspace } from '../helpers/mountGlxWorkspace'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

function gate() {
  let resume!: () => void
  const ready = new Promise<void>(resolve => { resume = resolve })
  return { resume, ready }
}

type Mounted = Awaited<ReturnType<typeof mountGlxWorkspace>>
async function saved(h: Mounted) {
  return modelToProjectData(await readGlxModel(h.filename, h.host.glx(h.documentId).key)).files['index.html']
}
const type = (input: HTMLTextAreaElement, value: string) => fireEvent.change(input, { target: { value } })

it('saves the focused source, retains newer input during the write, then saves that input on the next request', async () => {
  const h = await mountGlxWorkspace()
  const input = await h.open()
  const pause = gate()
  const driver = h.host.glx(h.documentId)
  const save = driver.saveContainer.bind(driver)
  const writing = vi.spyOn(driver, 'saveContainer').mockImplementationOnce(async (...args) => {
    await pause.ready
    return save(...args)
  })
  try {
    type(input, '写盘版本 A')
    fireEvent.click(screen.getByTitle(/Ctrl\+S/))
    await waitFor(() => expect(writing).toHaveBeenCalledOnce())
    expect(h.snapshot().files['index.html']).toBe('写盘版本 A')
    expect(input.readOnly).toBe(false)
    type(input, '写盘期间版本 B')
    await act(async () => { pause.resume(); await writing.mock.results[0].value })
    await waitFor(() => expect(h.owner.read().saving).toBeFalsy())
    expect(await saved(h)).toBe('写盘版本 A')
    expect(input.value).toBe('写盘期间版本 B')
    expect(h.ref.current!.session.getSnapshot().dirty).toBe(true)
    await act(async () => { expect(await h.ref.current!.flush()).toBe(true) })
    expect(await saved(h)).toBe('写盘期间版本 B')
    expect(h.saveWithDialog).toHaveBeenCalledTimes(2)
    expect(h.ref.current!.session.getSnapshot().dirty).toBe(false)
  } finally { pause.resume(); writing.mockRestore() }
})

it('refuses to close when newer focused input appears during preparation, preserving both versions', async () => {
  const h = await mountGlxWorkspace()
  const input = await h.open()
  type(input, '关闭版本 A')
  const pause = gate()
  const read = h.api.read.bind(h.api)
  const preparing = vi.spyOn(h.api, 'read').mockImplementationOnce(async id => {
    const captured = await read(id)
    await pause.ready
    return captured
  })
  try {
    let pending!: Promise<boolean>
    act(() => { pending = h.ref.current!.close() })
    await waitFor(() => { expect(preparing).toHaveBeenCalledOnce(); expect(input.readOnly).toBe(false) })
    expect(h.snapshot().files['index.html']).toBe('关闭版本 A')
    type(input, '关闭期间版本 B')
    await act(async () => { pause.resume(); expect(await pending).toBe(false) })
    expect(h.closeWithDialog).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('又有新输入')
    expect(h.saveWithDialog).not.toHaveBeenCalled()
    expect(input.value).toBe('关闭期间版本 B')
    expect(h.ref.current!.session.getSnapshot().dirty).toBe(true)
    expect(h.host.registry.has(h.documentId)).toBe(true)
  } finally { pause.resume(); preparing.mockRestore() }
})

it('keeps a failed save recoverable, retries it, and admits the original draft before switching documents', async () => {
  const h = await mountGlxWorkspace()
  const input = await h.open()
  const original = await saved(h)
  type(input, '写盘失败仍保留')
  const failure = vi.spyOn(h.host.glx(h.documentId), 'saveContainer').mockRejectedValueOnce(new Error('disk full'))
  try {
    await act(async () => { expect(await h.ref.current!.flush()).toBe(false) })
    expect(screen.getByRole('alert').textContent).toMatch(/disk full/)
    expect(h.snapshot().files['index.html']).toBe('写盘失败仍保留')
    expect(h.owner.read().dirty).toBe(true)
    const recovered = await h.host['journal'].recover(h.documentId)
    expect(modelToProjectData(recovered!.model).files['index.html']).toBe('写盘失败仍保留')
    expect(await saved(h)).toBe(original)
  } finally { failure.mockRestore() }
  await act(async () => { expect(await h.ref.current!.flush()).toBe(true) })
  expect(h.owner.read().dirty).toBe(false)
  expect(await saved(h)).toBe('写盘失败仍保留')
  type(input, '新建前原文保留')
  await act(async () => { expect(await h.ref.current!.preserveDraft('preserve')).toBe(true) })
  await operateGlx(h.host, {} as Electron.BrowserWindow, { type: 'new' })
  expect(h.host.registry.list()).toHaveLength(2)
  expect(h.owner.read().dirty).toBe(true)
  expect(h.snapshot().files['index.html']).toBe('新建前原文保留')
  expect(await saved(h)).toBe('写盘失败仍保留')
})
