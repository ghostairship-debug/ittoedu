// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import type { PptxPreviewRequest, PptxPreviewSnapshot } from '../../src/shared/workbench/officePreview'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each(['saved', 'failed', 'edited again'])('waits for an Office save receipt before closing a tab (%s)', async outcome => {
  const path = 'D:/slides.pptx'
  const slide = (filename: string, draftDirty: boolean): PptxPreviewSnapshot => ({
    binding: { path: filename, fileVersion: 'v1', bindingVersion: 1 }, bytes: new Uint8Array(), draftDirty,
  })
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const pptxPreview = vi.fn(async (request: PptxPreviewRequest) => {
    if (request.type === 'pptx-preview.open') return slide(request.path, request.path === path)
    await pending
    if (outcome === 'failed') throw new Error('本次写入失败')
    return slide(path, false)
  })
  const officeDocument = vi.fn(async () => undefined)
  vi.stubGlobal('desktopAPI', { pptxPreview, officeDocument })
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: {} as never }))
  for (const file of ['D:/other.pptx', path]) await act(async () => {
    await result.current.openTab({ path: file, name: file.slice(3), kind: 'presentation', lesson: null })
  })
  const [other, tab] = result.current.tabs
  let saving!: Promise<boolean>, closing!: Promise<boolean>
  await act(async () => { saving = result.current.saveOffice(tab.id) })
  expect(pptxPreview).toHaveBeenCalledWith({ type: 'pptx-preview.save', binding: tab.pptxSnapshot!.binding })
  act(() => { closing = result.current.closeTab(tab) })
  expect(result.current.tabs[1].officeClosePending).toBeUndefined()
  if (outcome === 'edited again') act(() => result.current.updateDirty(tab.id, true))
  act(() => result.current.setActiveTab(other.id))
  await act(async () => {
    finish()
    expect(await saving).toBe(outcome === 'saved')
    expect(await closing).toBe(outcome === 'saved')
  })
  expect(result.current.activeTab).toBe(other.id)
  expect(pptxPreview.mock.calls.filter(([request]) => request.type === 'pptx-preview.save')).toHaveLength(1)
  if (outcome === 'saved') {
    expect(officeDocument).toHaveBeenCalledExactlyOnceWith({ type: 'office-document.close', path, discard: false })
    expect(result.current.tabs.map(item => item.id)).toEqual([other.id])
  } else {
    expect(officeDocument).not.toHaveBeenCalled()
    expect(result.current.tabs[1]).toMatchObject({ id: tab.id, dirty: true, officeClosePending: 1 })
    if (outcome === 'failed') expect(result.current.tabs[1].officeError).toBe('本次写入失败')
    else expect(result.current.tabs[1].officeInputDirty).toBe(true)
  }
})
