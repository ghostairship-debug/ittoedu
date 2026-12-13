import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PdfPagePreview } from '../../src/renderer/documentFiles/media/PdfPagePreview'

const pdf = vi.hoisted(() => ({ getDocument: vi.fn() }))
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: pdf.getDocument }))

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('keeps the previous PDF page out of view while its replacement loads or fails, then reveals a successful page', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 400 * scale, height: 600 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
  }
  let rejectPage!: (reason: Error) => void
  const getPage = vi.fn((number: number) => number === 2
    ? new Promise<never>((_, reject) => { rejectPage = reject })
    : Promise.resolve(page))
  pdf.getDocument.mockReturnValue({ promise: Promise.resolve({ getPage }), destroy: async () => {} })
  const bytes = Uint8Array.of(1), ready = vi.fn()
  const preview = (index: number) => <div><PdfPagePreview bytes={bytes} page={index} onReady={ready} /></div>
  const view = render(preview(0))
  await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true))
  expect(view.getByLabelText('PDF 第 1 页')).toBeVisible()

  view.rerender(preview(1))
  await waitFor(() => expect(getPage).toHaveBeenLastCalledWith(2))
  expect(view.getByLabelText('PDF 第 2 页')).not.toBeVisible()
  await act(async () => { rejectPage(new Error('读取失败')) })
  expect(view.getByRole('alert')).toHaveTextContent('读取失败')
  expect(view.getByLabelText('PDF 第 2 页')).not.toBeVisible()

  view.rerender(preview(2))
  await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true))
  expect(view.getByLabelText('PDF 第 3 页')).toBeVisible()
  expect(view.queryByRole('alert')).toBeNull()
})
