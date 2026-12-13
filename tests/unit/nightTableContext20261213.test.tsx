import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import { CellSelection } from 'prosemirror-tables'
import { afterEach, expect, it, vi } from 'vitest'
import { SharedDocumentEditor } from '../../src/renderer/document/SharedDocumentEditor'
import { fromEditorDocument } from '../../src/renderer/document/documentAdapter'
import * as sessions from '../../src/renderer/document/editorSession'
import type { FlowTableBlock } from '../../src/shared/courseProjectTypes'
import { emptyDocumentResources } from '../../src/shared/document/resources'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mount() {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const text = (value: string) => ({ inlines: [{ type: 'text' as const, text: value }] })
  const columns = ['a', 'b', 'c'].map(id => ({ id, header: text(id) }))
  const table: FlowTableBlock = { id: 't', type: 'table', columns,
    rows: ['r1', 'r2', 'r3'].map(id => ({ id, cells: Object.fromEntries(columns.map(c => [c.id, text(id + c.id)])) })) }
  const factory = vi.spyOn(sessions, 'createLayoutEditor')
  const change = vi.fn(() => true)
  render(<SharedDocumentEditor document={{ content: { blocks: [table] }, resources: emptyDocumentResources() }} revision="0"
    target="flow" onDraft={() => {}} onChange={change} onUndo={() => {}} onRedo={() => {}} />)
  const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof sessions.createLayoutEditor>
  act(() => editor.setInputActive(true))
  const { view } = editor
  const cell = (label: string) => screen.getByText(label).closest('td,th')!
  const pos = (label: string) => view.posAtDOM(cell(label), 0) - 1
  const select = (a: string, b?: string) => act(() => {
    const { doc, tr } = view.state
    view.dispatch(tr.setSelection(b ? CellSelection.create(doc, pos(a), pos(b)) : TextSelection.create(doc, pos(a) + 2)))
  })
  const open = (label: string) => {
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: pos(label) + 3, inside: pos(label) })
    fireEvent.contextMenu(screen.getByText(label), { button: 2, clientX: 24, clientY: 42 })
    return within(screen.getByRole('menu', { name: '表格操作' }))
  }
  const command = (label: string, action: string) => {
    const menu = open(label)
    fireEvent.click(menu.getByRole('menuitem', { name: action }))
    expect(change).toHaveBeenCalledOnce()
    return fromEditorDocument(view.state.doc).blocks[0] as FlowTableBlock
  }
  return { select, command, open, pos, view }
}

it('deletes the right-clicked row outside an existing cell selection in the same table', () => {
  const h = mount()
  h.select('r1a', 'r1b')
  expect(h.command('r3c', '删除行').rows.map(r => r.id)).toEqual(['r1', 'r2'])
})

it('inserts beside the right-clicked header instead of the old body caret', () => {
  const h = mount()
  h.select('r1a')
  expect(h.command('c', '左侧插入列').columns.map(c => c.id)).toEqual(['a', 'b', expect.any(String), 'c'])
})

it('keeps the full reverse cell selection when right-clicking inside it to merge', () => {
  const h = mount()
  h.select('r2b', 'r1a')
  expect(h.command('r1b', '合并单元格').merges).toEqual([{ rowIds: ['r1', 'r2'], columnIds: ['a', 'b'] }])
})

it.each(['forward', 'backward'])('preserves a %s text selection across cells for clipboard actions', direction => {
  const editorClipboard = vi.fn()
  vi.stubGlobal('desktopAPI', { editorClipboard })
  const { view, pos, open } = mount()
  const start = pos('r1a') + 2, end = pos('r3c') + 5
  const selection = TextSelection.create(view.state.doc, direction === 'forward' ? start : end, direction === 'forward' ? end : start)
  act(() => view.dispatch(view.state.tr.setSelection(selection)))
  expect(view.state.selection.eq(selection)).toBe(true)
  const menu = open('r2b')
  const copy = menu.getByRole('menuitem', { name: '复制' })
  expect(copy).not.toHaveAttribute('aria-disabled', 'true')
  expect(menu.getByRole('menuitem', { name: '剪切' })).not.toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(copy)
  expect(editorClipboard).toHaveBeenCalledWith('copy')
  expect(view.state.selection.eq(selection)).toBe(true)
})
