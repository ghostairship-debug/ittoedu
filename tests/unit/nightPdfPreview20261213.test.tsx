import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PdfPagePreview } from '../../src/renderer/documentFiles/media/PdfPagePreview'

const pdf = vi.hoisted(() => ({ getDocument: vi.fn() }))
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: pdf.getDocument }))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function preview(width: number) {
  let resize!: () => void
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, width * 1.5))
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  const paint = vi.fn((_input: { canvas: HTMLCanvasElement }) => ({ promise: Promise.resolve(), cancel: vi.fn() }))
  const getPage = async () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 400 * scale, height: 600 * scale }),
    render: paint,
  })
  pdf.getDocument.mockReturnValue({ promise: Promise.resolve({ getPage }), destroy: async () => {} })
  const bytes = Uint8Array.of(1), ready = vi.fn()
  const page = (index: number) => <div><PdfPagePreview bytes={bytes} page={index} onReady={ready} /></div>
  const view = render(page(0))
  await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true))
  const canvas = view.getByLabelText('PDF 第 1 页') as HTMLCanvasElement
  return { canvas, paint, ready, drawImage, view, page, resizeTo: async (next: number) => {
    width = next
    await act(async () => resize())
  } }
}

it('keeps the last complete bitmap through pending and cancelled same-page zooms', async () => {
  const { canvas, paint, ready, drawImage, resizeTo } = await preview(400)
  let reject!: (error: Error) => void
  const cancel = vi.fn(() => reject(new Error('cancelled')))
  paint.mockReturnValueOnce({ promise: new Promise<void>((_, fail) => { reject = fail }), cancel })
  await resizeTo(500)
  expect(paint).toHaveBeenCalledTimes(2)
  expect(canvas.width).toBe(400)
  expect(canvas).toBeVisible()
  await resizeTo(650)
  expect(cancel).toHaveBeenCalledOnce()
  expect(canvas.width).toBe(650)
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(paint.mock.calls[2][0].canvas, 0, 0)
  expect(ready).toHaveBeenLastCalledWith(true)
})

it('skips identical capped pixels on zoom but renders a different page of the same size', async () => {
  const { canvas, paint, ready, resizeTo, view, page } = await preview(2500)
  expect(canvas.height).toBe(3600)
  await resizeTo(3200)
  expect(paint).toHaveBeenCalledOnce()
  expect(ready).toHaveBeenLastCalledWith(true)
  await act(async () => view.rerender(page(1)))
  expect(paint).toHaveBeenCalledTimes(2)
  expect(view.getByLabelText('PDF 第 2 页')).toBeVisible()
})
