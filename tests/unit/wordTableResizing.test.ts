import { afterEach, describe, expect, it, vi } from 'vitest'
import { columnResizingPluginKey, TableMap } from 'prosemirror-tables'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordInspection } from '../../src/renderer/documentFiles/office/wordEditorModel'

const editors: Array<ReturnType<typeof createWordEditor>> = []
afterEach(() => { editors.splice(0).forEach(editor => { if (!editor.view.isDestroyed) editor.destroy() }); document.body.replaceChildren(); vi.restoreAllMocks() })
function fixture(editable = true) {
  let version = 'original'
  const host = document.createElement('div'); document.body.appendChild(host)
  const inspection: WordInspection = { format: 'docx', tables: [[['A', 'B'], ['C', 'D']]], paragraphs: ['A', 'B', 'C', 'D'].map((text, index) => ({ index, text, editable: true, structureEditable: true })),
    body: [{ type: 'table', index: 0, rows: [[[0], [1]], [[2], [3]]], paragraphs: [0, 1, 2, 3], simple: true, columnSizing: { widths: [60, 80], editable, convertible: !editable } }] }
  const resized = vi.fn(async () => true), changed = vi.fn(), error = vi.fn()
  const editor = createWordEditor(host, inspection, { changed, selection: vi.fn(), composition: vi.fn(), error, stage: vi.fn(), save: vi.fn(), history: vi.fn(), resizeTableColumns: resized, readVersion: () => version })
  editor.view.setProps({ handleScrollToSelection: () => true }); editors.push(editor)
  const table = host.querySelector('table')!, width = 140 * 96 / 25.4
  Object.defineProperty(table, 'offsetWidth', { configurable: true, get: () => width })
  vi.spyOn(table, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: width * 2, bottom: 200, width: width * 2, height: 200, toJSON() { return this } })
  const start = () => {
    const handle = 1 + TableMap.get(editor.view.state.doc.firstChild!).map[0]
    editor.view.dispatch(editor.view.state.tr.setMeta(columnResizingPluginKey, { setHandle: handle }))
    host.querySelector('td')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 200 }))
  }
  const move = () => window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 200 + 20 * 96 / 25.4 * 2 }))
  const finish = () => window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, buttons: 0, clientX: 200 + 20 * 96 / 25.4 * 2 }))
  return { host, inspection, editor, resized, changed, error, start, move, finish, setVersion: () => { version = 'external-change' } }
}
describe('Word table direct column resizing', () => {
  it('previews through the mature colgroup renderer without document/history changes and commits once at 200% zoom', async () => {
    const f = fixture(), original = f.editor.view.state.doc
    f.start(); f.move()
    expect(f.editor.view.state.doc).toBe(original); expect(f.changed).not.toHaveBeenCalled(); expect(f.resized).not.toHaveBeenCalled()
    expect(Number.parseFloat(f.host.querySelector('col')!.style.width)).toBeCloseTo(80 * 96 / 25.4, 1)
    f.finish(); await Promise.resolve()
    expect(f.resized).toHaveBeenCalledExactlyOnceWith(0, [80, 80], 'original'); expect(f.changed).not.toHaveBeenCalled(); expect(f.error).not.toHaveBeenCalled()
  })
  it.each(['Escape', 'version', 'reset', 'lock', 'destroy'] as const)('cancels %s without publishing a resize or stale mouseup', async reason => {
    const f = fixture(); f.start(); f.move()
    if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    if (reason === 'version') f.setVersion()
    if (reason === 'reset') f.editor.reset(f.inspection)
    if (reason === 'lock') f.editor.setEditable(false)
    if (reason === 'destroy') f.editor.destroy()
    f.finish(); await Promise.resolve()
    expect(f.resized).not.toHaveBeenCalled(); expect(f.changed).not.toHaveBeenCalled(); expect(f.error).not.toHaveBeenCalled()
    if (reason !== 'destroy') expect(Number.parseFloat(f.host.querySelector('col')!.style.width)).toBeCloseTo(60 * 96 / 25.4, 1)
  })
  it('does not drag auto/pct layouts until their explicit owner conversion succeeds', () => {
    const f = fixture(false); f.start(); f.move(); f.finish()
    expect(f.resized).not.toHaveBeenCalled(); expect(f.changed).not.toHaveBeenCalled()
  })
})
