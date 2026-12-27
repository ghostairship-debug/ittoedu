import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { EditorSession, SlideEditor } from '@web-ppt/editor'
import PptxGenJS from 'pptxgenjs'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { PptxFileEditor } from '../../src/renderer/documentFiles/office/PptxFileEditor'
import type { PptxPreviewSnapshot } from '../../src/shared/workbench/officePreview'

let session: EditorSession, snapshot: PptxPreviewSnapshot
let cellId: string, objectId: string
// Use real PPTX markers and SDK selection. Only replace the browser paint surface in jsdom.
vi.mock('@web-ppt/editor', async original => {
  const sdk = await original<typeof import('@web-ppt/editor')>()
  return { ...sdk, async openEditor(...args: Parameters<typeof sdk.openEditor>) {
    const current = session = await sdk.openEditor(...args)
    current.mount = (element, options = {}) => {
      let slideId = options.slideId ?? current.editor.doc.slideOrder[0]
      return {
        element, get slideId() { return slideId },
        setSlide(id: string) { slideId = id; current.editor.select({ kind: 'none' }); options.onSlideChange?.(id) },
        registerTextUi: () => () => {}, queryRunProps: () => null, setZoom() {}, destroy() {},
      } as unknown as SlideEditor
    }
    return current
  } }
})

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
beforeAll(async () => {
  const deck = new PptxGenJS()
  const first = deck.addSlide()
  first.addText('同值', { x: 1, y: 1, w: 4, h: 1 })
  first.addText('同值', { x: 1, y: 3, w: 4, h: 1 })
  deck.addSlide().addTable([[{ text: '同值' }, { text: '同值' }], [{ text: '同值' }, { text: '同值' }]],
    { x: 1, y: 1, w: 6, h: 2 })
  const original = await deck.write({ outputType: 'uint8array' })
  if (!(original instanceof Uint8Array)) throw new Error('Expected PPTX bytes')
  const { paragraphs } = inspectOfficeFields(original)
  const cell = paragraphs.find(p => p.tableCell?.row === 1 && p.tableCell.column === 1)!
  const bind = (input: Uint8Array, paragraphId: string) => applyOfficeFields(input, { type: 'bind', paragraphId,
    text: '同值', start: 0, value: '同值', source: { path: '表格.xlsx', sheet: '统计', cell: 'B2', mode: 'live' } }).bytes
  const bytes = bind(bind(original, paragraphs[1].id), cell.id)
  const inspection = inspectOfficeContent(bytes, 'pptx')
  if (inspection.format !== 'pptx') throw new Error('Expected PPTX inspection')
  inspection.workspaceFields = inspectOfficeFields(bytes).fields
  cellId = inspection.workspaceFields.find(field => field.paragraphId === cell.id)!.id
  objectId = inspection.workspaceFields.find(field => field.paragraphId === paragraphs[1].id)!.id
  snapshot = { bytes, inspection, binding: { path: '目标.pptx', bindingVersion: 1, fileVersion: 'v1' } }
})

const props = () => ({ name: '目标.pptx', snapshot, onCommit: vi.fn(), onEdit: vi.fn(), onSave: vi.fn(),
  onDirtyChange: vi.fn(), onFocusChange: vi.fn(), onReload: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() })

it('waits for activation, selects the exact cell and object by marker without committing or repeating', async () => {
  const callbacks = props(), cell = { id: cellId, handled: vi.fn() }, shape = { id: objectId, handled: vi.fn() }
  const ui = render(<PptxFileEditor {...callbacks} active={false} revealField={cell} />)
  await waitFor(() => expect(screen.queryByText('正在打开可编辑文稿…')).toBeNull())
  expect(cell.handled).not.toHaveBeenCalled()
  ui.rerender(<PptxFileEditor {...callbacks} active revealField={cell} />)
  await waitFor(() => expect(cell.handled).toHaveBeenCalledOnce())
  expect(screen.getByRole('button', { name: '幻灯片 2' })).toHaveAttribute('aria-current', 'page')
  expect(session.editor.selection).toMatchObject({ kind: 'table', cells: [{ r: 1, c: 1 }] })
  expect(callbacks.onFocusChange).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, tableCells: [{ row: 1, column: 1 }] }))
  ui.rerender(<PptxFileEditor {...callbacks} active revealField={cell} snapshot={{ ...snapshot }} />)
  expect(cell.handled).toHaveBeenCalledOnce()
  ui.rerender(<PptxFileEditor {...callbacks} active revealField={shape} />)
  expect(shape.handled).toHaveBeenCalledOnce()
  const firstPage = session.editor.doc.slides[session.editor.doc.slideOrder[0]]
  expect(session.editor.selection).toMatchObject({ kind: 'elements', ids: [firstPage.children[1]] })
  expect(session.editor.isDirty()).toBe(false)
  expect(callbacks.onCommit).not.toHaveBeenCalled()
  expect(callbacks.onSave).not.toHaveBeenCalled()
  expect(callbacks.onEdit).not.toHaveBeenCalled()
})

it('reveals the current slide in the rail without moving focus or undoing manual scrolling on rerender', async () => {
  const callbacks = props()
  const ui = render(<PptxFileEditor {...callbacks} />)
  const second = await screen.findByRole('button', { name: '幻灯片 2' })
  const first = screen.getByRole('button', { name: '幻灯片 1' })
  const rail = second.closest('ol')!
  rail.getBoundingClientRect = () => new DOMRect(0, 100, 140, 120)
  first.getBoundingClientRect = () => new DOMRect(0, 100 - rail.scrollTop, 140, 80)
  second.getBoundingClientRect = () => new DOMRect(0, 190 - rail.scrollTop, 140, 80)
  const canvas = screen.getByTestId('pptx-edit-surface')
  canvas.focus()
  fireEvent.click(second)
  expect(rail.scrollTop).toBe(50)
  expect(canvas).toHaveFocus()
  rail.scrollTop = 25
  ui.rerender(<PptxFileEditor {...callbacks} name="课堂版.pptx" />)
  expect(rail.scrollTop).toBe(25)
  fireEvent.click(first)
  expect(rail.scrollTop).toBe(0)
  expect(canvas).toHaveFocus()
})

it('keeps the panned slide on tab return but recenters for zoom, fit and explicit field navigation', async () => {
  const callbacks = props()
  const ui = render(<PptxFileEditor {...callbacks} active />)
  const zoom = await screen.findByLabelText('幻灯片缩放')
  const viewport = screen.getByTestId('pptx-edit-surface').parentElement!
  Object.defineProperties(viewport, {
    clientWidth: { value: 800 }, clientHeight: { value: 500 },
    scrollWidth: { value: 1800 }, scrollHeight: { value: 1200 },
  })
  const pan = () => { viewport.scrollLeft = 110; viewport.scrollTop = 75 }
  const position = () => [viewport.scrollLeft, viewport.scrollTop]
  fireEvent.change(zoom, { target: { value: '1.5' } })
  expect(position()).toEqual([500, 350])
  fireEvent.click(screen.getByRole('button', { name: '幻灯片 2' }))
  pan()
  ui.rerender(<PptxFileEditor {...callbacks} active={false} />)
  ui.rerender(<PptxFileEditor {...callbacks} active />)
  expect(screen.getByRole('button', { name: '幻灯片 2' })).toHaveAttribute('aria-current', 'page')
  expect(position()).toEqual([110, 75])
  fireEvent.click(screen.getByRole('button', { name: '适应窗口并居中' }))
  expect(position()).toEqual([500, 350])
  pan()
  ui.rerender(<PptxFileEditor {...callbacks} active={false} />)
  ui.rerender(<PptxFileEditor {...callbacks} active revealField={{ id: objectId, handled: vi.fn() }} />)
  expect(screen.getByRole('button', { name: '幻灯片 1' })).toHaveAttribute('aria-current', 'page')
  expect(position()).toEqual([500, 350])
  expect(callbacks.onCommit).not.toHaveBeenCalled()
})

it('keeps an active composition intact and refuses copied, missing or invalid markers without changing slides', async () => {
  const callbacks = props(), request = { id: cellId, handled: vi.fn() }
  const ui = render(<PptxFileEditor {...callbacks} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '幻灯片 1' })).toBeInTheDocument())
  const surface = screen.getByTestId('pptx-edit-surface')
  fireEvent.compositionStart(surface)
  ui.rerender(<PptxFileEditor {...callbacks} revealField={request} />)
  expect(request.handled).not.toHaveBeenCalled()
  fireEvent.compositionEnd(surface)
  await waitFor(() => expect(request.handled).toHaveBeenCalledOnce())
  fireEvent.click(screen.getByRole('button', { name: '幻灯片 1' }))
  const original = snapshot.inspection!.workspaceFields!.find(field => field.id === cellId)!
  for (const workspaceFields of [[], [original, original], [{ ...original, duplicateId: true }],
    [{ ...original, tableCell: { row: 15, column: 1 } }]]) {
    const invalid = { id: cellId, handled: vi.fn() }
    const inspection = { ...snapshot.inspection!, workspaceFields }
    ui.rerender(<PptxFileEditor {...callbacks} snapshot={{ ...snapshot, inspection }} revealField={invalid} />)
    expect(invalid.handled).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert')).toHaveTextContent('无法唯一定位')
    expect(screen.getByRole('button', { name: '幻灯片 1' })).toHaveAttribute('aria-current', 'page')
    expect(session.editor.selection.kind).toBe('none')
  }
  expect(callbacks.onCommit).not.toHaveBeenCalled()
})
