import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TextFormatActions, type TextFormatView } from '../../src/renderer/editing/quickbar/TextFormatActions'
import { QuickBarButton, SelectionQuickBar } from '../../src/renderer/editing/quickbar/SelectionQuickBar'
import { CanvasPlainTextEditor, type CanvasPlainTextEditorHandle } from '../../src/renderer/ui/CanvasPlainTextEditor'
import { HtmlSelectionToolbar } from '../../src/renderer/documentFiles/html/HtmlSelectionToolbar'
import type { HtmlSelectedTarget } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

const geometry = ['getClientRects', 'getBoundingClientRect'] as const
const descriptors = geometry.map(key => Object.getOwnPropertyDescriptor(Range.prototype, key))
beforeEach(() => {
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks()
  geometry.forEach((key, index) => { if (descriptors[index]) Object.defineProperty(Range.prototype, key, descriptors[index]!); else Reflect.deleteProperty(Range.prototype, key) })
})
const bar = (children: React.ReactNode) => <SelectionQuickBar anchor={{ left: 100, top: 100, width: 200, height: 60 }}
  bounds={{ left: 0, top: 0, right: 1000, bottom: 700 }} label="当前目标快捷工具">{children}</SelectionQuickBar>

it('whole-object formatting reports mixed runs and emits the same explicit format commands', () => {
  const patch = vi.fn()
  const view: TextFormatView = { text: 'A😀B', runs: [{ start: 1, end: 3, style: { fontSize: 40, bold: true, fontFamily: 'Georgia' } }],
    style: { fontFamily: 'Arial', fontSize: 16, color: '#000000', bold: false, italic: false, underline: false, highlightColor: null, align: 'left', lineSpacing: 0 } }
  render(bar(<TextFormatActions view={view} patch={patch} />))
  expect(screen.getByText('全文')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '加粗' })).toHaveAttribute('aria-pressed', 'mixed')
  expect(screen.getByRole('spinbutton', { name: '字号' })).toHaveAttribute('placeholder', '混合')
  expect(screen.getByRole('combobox', { name: '字体' })).toHaveValue('__mixed')
  fireEvent.click(screen.getByRole('button', { name: '加粗' }))
  expect(patch).toHaveBeenLastCalledWith({ style: { bold: true } })
  fireEvent.change(screen.getByRole('spinbutton', { name: '字号' }), { target: { value: '24' } })
  expect(patch).toHaveBeenLastCalledWith({ style: { fontSize: 24 } })
  fireEvent.click(screen.getByRole('button', { name: '减小字号' }))
  expect(patch).toHaveBeenLastCalledWith({ fontSizeStep: -1 })
})

it('a plain input keeps its draft and range while a quick-bar field takes focus, then finishes on a real departure', async () => {
  const commit = vi.fn(), ref = createRef<CanvasPlainTextEditorHandle>()
  render(<><CanvasPlainTextEditor editorRef={ref} bounds={{ x: 0, y: 0, width: 200, height: 40 }} value="literal <text>" label="字段" presentation="inline"
    onCommit={commit} onCancel={() => {}} />
    {bar(<><input aria-label="工具条输入" /><QuickBarButton label="全选文字" onClick={() => ref.current?.selectAll()} /></>)}<button>画布外</button></>)
  const input = screen.getByRole('textbox', { name: '字段' }), control = screen.getByRole('textbox', { name: '工具条输入' })
  await act(async () => { control.focus() })
  expect(commit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '全选文字' }))
  expect(document.getSelection()?.toString()).toBe('literal <text>')
  input.textContent = 'updated <literal>'
  fireEvent.input(input)
  await act(async () => { screen.getByRole('button', { name: '画布外' }).focus() })
  expect(commit).toHaveBeenCalledOnce()
  expect(commit).toHaveBeenCalledWith('updated <literal>')
})

it('plain completion waits for IME and applies the final composed text once', async () => {
  const commit = vi.fn(), ref = createRef<CanvasPlainTextEditorHandle>()
  render(<CanvasPlainTextEditor editorRef={ref} bounds={{ x: 0, y: 0, width: 200, height: 40 }} value="原稿" label="字段" presentation="inline" onCommit={commit} onCancel={() => {}} />)
  const input = screen.getByRole('textbox', { name: '字段' })
  fireEvent.compositionStart(input)
  act(() => ref.current?.complete())
  expect(commit).not.toHaveBeenCalled()
  input.textContent = '输入完成'
  fireEvent.compositionEnd(input)
  expect(commit).toHaveBeenCalledOnce()
  expect(commit).toHaveBeenCalledWith('输入完成')
})

it('an editable HTML text leaf without formatting geometry offers one plain-text toolbar and respects composition when finishing', () => {
  const text = 'literal field', source = `<p>${text}</p>`
  const committed: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'field.html' }, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0 }
  const target: HtmlSelectedTarget = {
    report: { handle: 'field', kind: 'text', rawText: text, domPath: [], sectionOrder: null,
      attributeName: null, rect: { x: 0, y: 0, width: 200, height: 30 }, scriptCreated: false },
    resolved: { status: 'editable', handle: 'field', locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
      bindingVersion: 0, targetKind: 'text', elementSpan: { start: 0, end: source.length },
      valueSpan: { start: 3, end: 3 + text.length }, attributeName: null, expectedRaw: text } },
  }
  const complete = vi.fn(), style = vi.fn()
  const tools = (composing: boolean) => <HtmlSelectionToolbar target={target} committed={committed}
    lease={{ documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 0, loadId: 'load', leaseId: 'lease', url: 'about:blank' }}
    anchor={{ left: 100, top: 100, width: 200, height: 30 }} bounds={{ left: 0, top: 0, right: 1000, bottom: 700 }}
    editing composing={composing} displayOnly={false} style={{}} onEdit={complete} onStyle={style} prepareTarget={async () => target} />
  const ui = render(tools(true))
  const toolbar = screen.getByRole('toolbar', { name: 'HTML 对象快捷工具条' })
  expect(screen.getAllByRole('toolbar')).toHaveLength(1)
  expect(within(toolbar).getByText('纯文本')).toBeInTheDocument()
  expect(within(toolbar).queryByRole('button', { name: '加粗' })).toBeNull()
  const finish = within(toolbar).getByRole('button', { name: '完成编辑' })
  expect(finish).toBeDisabled()
  ui.rerender(tools(false))
  expect(finish).toBeEnabled()
  fireEvent.click(finish)
  expect(complete).toHaveBeenCalledOnce()
  expect(style).not.toHaveBeenCalled()
})
