import { StrictMode } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import type { OfficeField } from '../../src/shared/workbench/officeFields'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const field: OfficeField = {
  id: 'total', paragraphId: 'p2', start: '😀42，'.length, value: '42', lastValue: '30', conflict: true,
  source: { path: '表.xlsx', sheet: '成绩', cell: 'A1', mode: 'live' },
}

function snapshot(fields: OfficeField[], version = 1): OfficeDocumentSnapshot {
  return {
    binding: { path: 'C:/成绩.docx', bindingVersion: version, fileVersion: String(version) },
    bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] },
    inspection: {
      format: 'docx', workspaceFields: fields,
      paragraphs: [{ index: 0, text: '42' }, { index: 1, text: '42' }, { index: 2, text: '😀42，42分',
        runs: [{ text: '😀42，4', style: {} }, { text: '2分', style: { bold: true } }] }],
      tables: [[['42', '😀42，42分']]],
      body: [{ type: 'paragraph', index: 0 }, { type: 'table', index: 0, simple: true, paragraphs: [1, 2], rows: [[[1], [2]]] }],
    },
  }
}

function setup() {
  const create = wordKernel.createWordEditor, scroll = vi.fn(() => true)
  let editor!: ReturnType<typeof create>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => {
    editor = create(...args)
    editor.view.setProps({ handleScrollToSelection: scroll })
    return editor
  })
  const props = { name: '成绩.docx', onEdit: vi.fn(), onSave: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onDirtyChange: vi.fn() }
  const handled = vi.fn()
  const ui = (current: OfficeDocumentSnapshot, active = true, id: string | null = field.id) =>
    <StrictMode><DocxFileEditor {...props} snapshot={current} active={active} revealField={id ? { id, handled } : undefined} /></StrictMode>
  return { ui, view: () => editor.view, handled, scroll, props }
}

it('reveals the latest marked range inside a Word table after activation without editing or republishing the request', async () => {
  const { ui, view, handled, scroll, props } = setup()
  const body = { ...field, paragraphId: 'p0', start: 0 }
  const page = render(ui(snapshot([body]), false))
  await act(async () => {})
  expect(handled).not.toHaveBeenCalled()
  const current = snapshot([field], 2)
  await act(async () => page.rerender(ui(current)))
  expect(handled).toHaveBeenCalledTimes(1)
  expect(scroll).toHaveBeenCalledTimes(1)
  expect(view().hasFocus()).toBe(true)
  const { $from, $to } = view().state.selection
  expect($from.parent.attrs.index).toBe(2)
  expect([$from.parentOffset, $to.parentOffset]).toEqual([field.start, field.start + 2])
  expect(window.getSelection()?.toString()).toBe('42')
  await act(async () => page.rerender(ui(current)))
  expect(handled).toHaveBeenCalledTimes(1)
  page.rerender(ui(current, true, null))
  await act(async () => page.rerender(ui(snapshot([body], 3))))
  expect(view().state.selection.$from.parent.attrs.index).toBe(0)
  expect(handled).toHaveBeenCalledTimes(2)
  expect(props.onEdit).not.toHaveBeenCalled()
  expect(props.onDirtyChange).not.toHaveBeenCalled()
  expect(props.onSave).not.toHaveBeenCalled()
})

it('preserves the current selection when a marker is missing, duplicated or no longer matches the exact text range', async () => {
  const { ui, handled, view, scroll } = setup()
  const page = render(ui(snapshot([])))
  await act(async () => {})
  expect(screen.getByRole('alert')).toHaveTextContent('找不到')
  const original = view().state.selection
  const duplicate = { ...field, id: 'total-2', duplicateId: true }
  await act(async () => page.rerender(ui(snapshot([duplicate], 2), true, duplicate.id)))
  expect(screen.getByRole('alert')).toHaveTextContent('标记重复')
  await act(async () => page.rerender(ui(snapshot([{ ...field, start: 0 }], 3))))
  expect(screen.getByRole('alert')).toHaveTextContent('无法确定关联文字')
  expect(view().state.selection.eq(original)).toBe(true)
  expect(handled).toHaveBeenCalledTimes(3)
  expect(scroll).not.toHaveBeenCalled()
})

it('leaves unsent typing alone when a reveal request arrives', async () => {
  const { ui, view, handled, props } = setup(), current = snapshot([field])
  const page = render(ui(current, true, null))
  act(() => view().dispatch(view().state.tr.insertText('正在输入')))
  const original = view().state
  await act(async () => page.rerender(ui(current)))
  expect(view().state.selection.eq(original.selection)).toBe(true)
  expect(view().state.doc.textContent).toContain('正在输入')
  expect(handled).not.toHaveBeenCalled()
  expect(props.onEdit).not.toHaveBeenCalled()
  expect(props.onSave).not.toHaveBeenCalled()
})
