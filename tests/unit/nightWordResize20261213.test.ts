import { afterEach, expect, it, vi } from 'vitest'
import { columnResizingPluginKey, TableMap } from 'prosemirror-tables'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

const opened: Array<ReturnType<typeof createWordEditor>> = []
afterEach(() => {
  for (const editor of opened.splice(0)) editor.destroy()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function fixture() {
  const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '原文' }] })
  const { bytes } = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [
    { type: 'insertTable', after: 0, rows: 1, columns: 2 },
    { type: 'tableCell', table: 0, row: 0, column: 1, text: '保留' },
  ] })
  const original = inspectOfficeContent(bytes, 'docx')
  if (original.format !== 'docx') throw new Error('Expected Word')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const resize = vi.fn(async (table: number, widths: number[], _version: string) => {
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'tableColumnWidths', table, widths }] })
    const reopened = inspectOfficeContent(saved.bytes, 'docx')
    if (reopened.format !== 'docx') throw new Error('Expected Word')
    expect(reopened.tables).toEqual(original.tables)
    expect(reopened.body?.[1]).toMatchObject({ type: 'table', columnSizing: { widths: [79.38, widths[1] === 5 ? 5.01 : widths[1]], editable: true } })
    return true
  })
  const editor = createWordEditor(host, original, { changed: vi.fn(), selection: vi.fn(), composition: vi.fn(),
    error: vi.fn(), stage: vi.fn(), save: vi.fn(), history: vi.fn(), resizeTableColumns: resize })
  opened.push(editor)
  const dom = host.querySelector('table')!
  Object.defineProperty(dom, 'offsetWidth', { value: 600 })
  vi.spyOn(dom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 100))
  const { view } = editor
  const handle = view.state.doc.child(0).nodeSize + 1 + TableMap.get(view.state.doc.child(1)).map[1]!
  view.dispatch(view.state.tr.setMeta(columnResizingPluginKey, { setHandle: handle }))
  dom.querySelectorAll('td')[1]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 600 }))
  const move = (clientX: number, buttons = 1) => window.dispatchEvent(new MouseEvent('mousemove', { clientX, buttons }))
  const up = (clientX: number, button = 0, buttons = 0) => window.dispatchEvent(new MouseEvent('mouseup', { clientX, button, buttons }))
  return { resize, move, up }
}

it('saves the second column at the primary release coordinate even without a last move', async () => {
  const { resize, up } = await fixture()
  up(696)
  expect(resize).toHaveBeenCalledExactlyOnceWith(0, [79.38, 104.78], '')
  await resize.mock.results[0]!.value
})

it('accepts zero as the actual release coordinate and ignores a secondary release', async () => {
  const { resize, move, up } = await fixture()
  move(696)
  up(696, 2, 1)
  expect.soft(resize).not.toHaveBeenCalled()
  up(0)
  expect(resize).toHaveBeenCalledExactlyOnceWith(0, [79.38, 5], '')
  await resize.mock.results[0]!.value
})

it.each(['blur', 'lost primary', 'returned to start'])('does not save a stale preview after %s', async reason => {
  const { resize, move, up } = await fixture()
  move(696)
  if (reason === 'blur') window.dispatchEvent(new Event('blur'))
  if (reason === 'lost primary') move(700, 2)
  up(reason === 'returned to start' ? 600 : 720)
  expect(resize).not.toHaveBeenCalled()
})
