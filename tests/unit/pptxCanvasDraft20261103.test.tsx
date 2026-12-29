// @vitest-environment jsdom
import { createRef } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import PptxGenJS from 'pptxgenjs'
import type { EditorSession, SlideEditor, SlideEditorOptions } from '@web-ppt/editor'
import type { PptxPreviewSnapshot } from '../../src/shared/workbench/officePreview'
import type { OfficeEditorHandle } from '../../src/renderer/documentFiles/office/officeEditorHandle'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { validateOfficeFileCandidate } from '../../src/main/workbench/office/officeFileCandidate'
import { bindOfficeCardEdit } from '../../src/main/workbench/execution/officeCardScope'
import { executionFileContextSchema, formatExecutionFileContext } from '../../src/shared/workbench/fileContext'
import { OfficeSelectionHost } from '../../src/renderer/documentFiles/office/OfficeSelectionTools'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { fileFocusReference, fileReferenceLabel } from '../../src/renderer/workbench/composerFileReferences'
import { PptxFileEditor } from '../../src/renderer/documentFiles/office/PptxFileEditor'
import { copyPptxObjects, queryPptxTableSelection } from '../../src/renderer/documentFiles/office/pptxCanvasCommands'
import type { PptxFilePreviewProps } from '../../src/renderer/documentFiles/office/PptxFilePreview'

const opened = vi.hoisted(() => [] as EditorSession[])
const playback = vi.hoisted(() => ({ props: null as PptxFilePreviewProps | null }))
vi.mock('@web-ppt/editor', async original => {
  const actual = await original<typeof import('@web-ppt/editor')>()
  return { ...actual, openEditor: vi.fn(async (...args: Parameters<typeof actual.openEditor>) => {
    const session = await actual.openEditor(...args); opened.push(session)
    // Keep the real document/parser/commands. Only browser rendering is replaced;
    // geometry/text paint is covered by the Electron canvas test, not jsdom.
    session.mount = (container: HTMLElement, options: SlideEditorOptions = {}) => {
      let slideId = options.slideId ?? session.editor.doc.slideOrder[0], destroyed = false
      const element = document.createElement('div'); element.tabIndex = 0; container.append(element)
      return {
        element, get slideId() { return slideId }, get destroyed() { return destroyed },
        setSlide(id: string) { slideId = id; session.editor.select({ kind: 'none' }); options.onSlideChange?.(id) },
        setZoom() {}, registerTextUi() { return () => {} }, queryRunProps() { return null },
        destroy() { destroyed = true; element.remove() },
      } as unknown as SlideEditor
    }
    return session
  }) }
})
vi.mock('../../src/renderer/documentFiles/office/PptxFilePreview', () => ({ PptxFilePreview: (props: PptxFilePreviewProps) => { playback.props = props; return null } }))
let original: PptxPreviewSnapshot, changed: PptxPreviewSnapshot, removed: PptxPreviewSnapshot
beforeAll(async () => {
  async function fixture(title: string, version: string, keepSecond = true): Promise<PptxPreviewSnapshot> {
    const ppt = new PptxGenJS(), slide = ppt.addSlide(); ppt.layout = 'LAYOUT_WIDE'
    slide.addText(title, { x: 1, y: 1, w: 5, h: 1, fontSize: 24 })
    if (keepSecond) slide.addText('第二个对象', { x: 1, y: 3, w: 5, h: 1 })
    const bytes = await ppt.write({ outputType: 'uint8array' }); if (!(bytes instanceof Uint8Array)) throw new Error('fixture expected')
    const inspection = inspectOfficeContent(bytes, 'pptx'); if (inspection.format !== 'pptx') throw new Error('PPT inspection expected')
    return { binding: { path: 'D:/canvas.pptx', bindingVersion: 1, fileVersion: version }, bytes, inspection, history: { undoDepth: 1, redoDepth: 0, entries: [] } }
  }
  original = await fixture('人工原件', 'v1'); changed = await fixture('模型新内容', 'v2'); removed = await fixture('删除之后', 'v3', false)
})
beforeEach(() => {
  opened.length = 0
  playback.props = null
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); vi.unstubAllGlobals(); vi.restoreAllMocks() })
function props() {
  return { snapshot: original, name: 'canvas.pptx', onCommit: vi.fn(async (_binding, bytes: Uint8Array) => ({ ...original, bytes, binding: { ...original.binding, fileVersion: 'saved' } })),
    onUndo: vi.fn(async () => {}), onRedo: vi.fn(async () => {}), onReload: vi.fn(async () => {}), onEdit: vi.fn(async () => {}), onDirtyChange: vi.fn(), onFocusChange: vi.fn() }
}
async function ready() {
  await waitFor(() => {
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled()
    // Session readiness precedes the passive mount effect; user canvas actions
    // require the mounted view, as the Electron test's painted-text wait does.
    expect(screen.getByTestId('pptx-edit-surface').firstElementChild).not.toBeNull()
  })
  await act(async () => { await Promise.resolve() })
  return opened[0].editor
}

describe('PPT host draft, clipboard and focus boundaries', () => {
  it('protects slides displayed in GLX and offers local recovery if another change is rejected', async () => {
    if (!(new TextEncoder().encode('') instanceof Uint8Array)) {
      vi.stubGlobal('TextEncoder', class extends TextEncoder {
        override encode(input?: string) { return Uint8Array.from(super.encode(input)) }
      })
    }
    const ppt = new PptxGenJS()
    ppt.addSlide().addText('共享页面')
    ppt.addSlide().addText('尚未使用')
    const bytes = await ppt.write({ outputType: 'uint8array' })
    if (!(bytes instanceof Uint8Array)) throw new Error('PPT fixture expected')
    const inspection = inspectOfficeContent(bytes, 'pptx')
    if (inspection.format !== 'pptx') throw new Error('PPT inspection expected')
    const callbacks = props(), ref = createRef<OfficeEditorHandle>(), discard = vi.fn(async () => {})
    callbacks.onCommit.mockRejectedValue(new Error('写入失败'))
    render(<PptxFileEditor {...callbacks} ref={ref} snapshot={{ ...original, bytes, inspection }}
      isDisplayedSlide={part => part === inspection.slides[0].part} onDiscardLocalChanges={discard} />)
    const editor = await ready()
    const remove = screen.getByRole('button', { name: '删除幻灯片' })
    fireEvent.click(remove)
    expect(screen.getByRole('alert')).toHaveTextContent('请先在属性中切换')
    expect(editor.doc.slideOrder).toHaveLength(2)
    expect(editor.isDirty()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '幻灯片 2' }))
    fireEvent.click(remove)
    expect(editor.doc.slideOrder).toHaveLength(1)
    expect(editor.isDirty()).toBe(true)
    await act(async () => { expect(await ref.current?.flush()).toBe(false) })
    expect(screen.getByRole('alert')).toHaveTextContent('写入失败')
    fireEvent.click(screen.getByRole('button', { name: '放弃本次 PPT 修改…' }))
    expect(discard).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认放弃并重载' }))
    expect(discard).toHaveBeenCalledOnce()
    expect(callbacks.onUndo).not.toHaveBeenCalled()
  })

  it('hands a single table cell to chat and the AI card and resumes manual work there after a draft edit', async () => {
    const ppt = new PptxGenJS()
    ppt.addSlide().addTable([[{ text: '相同' }, { text: '相同' }], [{ text: '下一行' }, { text: '保留' }]], { x: 1, y: 1, w: 6, h: 2 })
    const bytes = await ppt.write({ outputType: 'uint8array' })
    if (!(bytes instanceof Uint8Array)) throw new Error('PPT fixture expected')
    const { path } = original.binding, callbacks = props(), openCard = vi.spyOn(elementCards, 'openOffice')
    const ui = (data: Uint8Array, version: number) => {
      const inspection = inspectOfficeContent(data, 'pptx')
      if (inspection.format !== 'pptx') throw new Error('PPT inspection expected')
      const binding = { path, bindingVersion: version, fileVersion: 'office-draft:table:' + version }
      officeFocus.setOpenFiles([{ format: 'pptx', ...binding }], path)
      return <OfficeSelectionHost.Provider value={{ path, prepare: async () => true }}>
        <PptxFileEditor {...callbacks} snapshot={{ ...original, binding, bytes: data, inspection }}
          onFocusChange={focus => officeFocus.updateLocation(path, focus)} />
      </OfficeSelectionHost.Provider>
    }
    const screenView = render(ui(bytes, 1)), editor = await ready()
    const id = editor.doc.slides[editor.doc.slideOrder[0]].children[0], cells = [{ r: 0, c: 1 }]
    act(() => editor.select({ kind: 'table', id, cells }))
    const reference = fileFocusReference(officeFocus.current())!
    expect(fileReferenceLabel(reference)).toBe('第 1 页 · 表格第 1 行第 2 列')
    fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
    const restrict = screen.getByRole('checkbox', { name: '仅修改此选区' })
    expect(restrict).toBeEnabled()
    expect(restrict).not.toBeChecked()
    const prepare = openCard.mock.calls[0][1]
    expect((await prepare(false)).fileContext.officeCard?.restrictToSelection).toBe(false)
    fireEvent.click(restrict)
    const context = executionFileContextSchema.parse((await prepare(true)).fileContext), target = context.officeCard!
    expect(context.references[0].focus).toEqual(reference.focus)
    const description = formatExecutionFileContext(context)
    expect(description).toMatch(/tableCells.*零基.*row.*column/)
    expect(description).toContain('"tableCells":[{"row":0,"column":1}]')
    const selected = target.selection
    if (selected?.format !== 'pptx') throw new Error('PPT cell selection expected')
    expect(selected.tableCells).toEqual([{ row: 0, column: 1 }])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '关闭 AI 卡' })) })
    const inspection = inspectOfficeContent(bytes, 'pptx')
    if (inspection.format !== 'pptx') throw new Error('PPT inspection expected')
    const { part, partVersion } = inspection.slides[0]
    const content = { format: 'pptx' as const, edits: [{ type: 'tableCell' as const, slide: selected.page, part, partVersion,
      shapeId: selected.shapeIds[0], ...selected.tableCells![0], text: '修改后' }] }
    bindOfficeCardEdit(target, { name: 'office.edit', input: { path, content } })
    const result = await applyOfficeContent(bytes, { ...content, operation: 'edit' })
    const plan = { format: 'pptx' as const, changes: [{ part, partVersion }] }
    expect(validateOfficeFileCandidate(bytes, result.bytes, plan, selected).changedParts).toEqual([part])
    const outside = await applyOfficeContent(bytes, { ...content, operation: 'edit', edits: [...content.edits, { ...content.edits[0], column: 0 }] })
    expect(() => validateOfficeFileCandidate(bytes, outside.bytes, plan, selected)).toThrow('所选 PPT 单元格之外')
    screenView.rerender(ui(result.bytes, 2))
    await waitFor(() => expect(opened[1]?.editor.selection).toMatchObject({ kind: 'table', cells }))
    const next = opened[1].editor, tableId = next.doc.slides[next.doc.slideOrder[0]].children[0]
    act(() => next.exec({ type: 'EditText', id: tableId, cell: cells[0],
      ops: [{ type: 'replace', from: { p: 0, r: 0, off: 3 }, to: { p: 0, r: 0, off: 3 }, text: '续写' }] }))
    const table = next.effectiveElement(tableId)
    if (table.kind !== 'table') throw new Error('table expected')
    expect(table.rows.map(row => row.cells.map(cell => cell.text?.paragraphs[0].runs.map(run => run.text).join(''))))
      .toEqual([['相同', '修改后续写'], ['下一行', '保留']])
  })

  it('converts the flushed draft and reopens slide design, timings, object animations, jump and presenter notes', async () => {
    // jsdom supplies Node's TextEncoder but its own Uint8Array constructor.
    // The SDK validates serialized relationship parts with instanceof Uint8Array.
    if (!(new TextEncoder().encode('') instanceof Uint8Array)) {
      vi.stubGlobal('TextEncoder', class extends TextEncoder {
        override encode(input?: string) { return Uint8Array.from(super.encode(input)) }
      })
    }
    const callbacks = props(), onImportGlx = vi.fn(async () => {})
    render(<PptxFileEditor {...callbacks} onImportGlx={onImportGlx} />)
    const editor = await ready()
    fireEvent.click(screen.getByRole('button', { name: '新增幻灯片' }))
    const [first, second] = editor.doc.slideOrder
    fireEvent.click(screen.getByRole('button', { name: '幻灯片 1' }))
    const id = editor.doc.slides[first].children[0]
    act(() => editor.select({ kind: 'elements', ids: [id], enteredGroup: null }))
    fireEvent.click(screen.getByRole('tab', { name: '设计' }))
    fireEvent.change(screen.getByLabelText('演讲者备注'), { target: { value: '开场\n请回答这个问题' } })
    fireEvent.change(screen.getByLabelText('当前页背景色'), { target: { value: '#f6ead3' } })
    fireEvent.change(screen.getByLabelText('点击对象跳转到幻灯片'), { target: { value: second } })
    fireEvent.click(screen.getByRole('tab', { name: '放映' }))
    fireEvent.change(screen.getByLabelText('幻灯片切换效果'), { target: { value: 'fade' } })
    fireEvent.change(screen.getByLabelText('切换时长'), { target: { value: '1500' } })
    fireEvent.click(screen.getByRole('button', { name: '将此切换应用到全部幻灯片' }))
    fireEvent.change(screen.getByLabelText('为选中对象添加动画'), { target: { value: 'entrance:fade' } })
    fireEvent.change(screen.getByLabelText('为选中对象添加动画'), { target: { value: 'emphasis:spin' } })
    fireEvent.click(screen.getByRole('button', { name: '动画顺序和计时' }))
    fireEvent.change(screen.getByLabelText('动画延迟 2'), { target: { value: '250' } })
    fireEvent.change(screen.getByLabelText('动画触发 2'), { target: { value: 'afterPrev' } })
    fireEvent.click(screen.getByRole('button', { name: '从原件创建工程' }))
    await waitFor(() => expect(onImportGlx).toHaveBeenCalledOnce())
    expect(callbacks.onCommit).toHaveBeenCalledOnce()
    expect(callbacks.onCommit.mock.invocationCallOrder[0]).toBeLessThan(onImportGlx.mock.invocationCallOrder[0])
    const { openEditor } = await import('@web-ppt/editor')
    const { querySlideNotes, querySlideTransition, querySlideAnimations, querySlideBackground, queryElementLink } = await import('@web-ppt/edit-core')
    const reopened = await openEditor(callbacks.onCommit.mock.calls[0][1])
    try {
      const doc = reopened.editor.doc
      const [one, two] = doc.slideOrder
      expect(querySlideNotes(doc, [one]).value).toBe('开场\n请回答这个问题')
      expect(querySlideBackground(doc, [one]).value).toMatchObject({ type: 'solid', color: 'rgb(246,234,211)' })
      expect(queryElementLink(doc, [doc.slides[one].children[0]]).value).toEqual({ kind: 'slide', slideId: two })
      expect(querySlideTransition(doc, [one, two])).toMatchObject({ mixed: false, value: { type: 'fade', durationMs: 1500 } })
      expect(querySlideAnimations(doc, [one]).value).toMatchObject([
        { kind: 'entrance', effect: 'fade', trigger: 'click' },
        { kind: 'emphasis', effect: 'spin', trigger: 'afterPrev', delayMs: 250 },
      ])
    } finally { reopened.dispose() }
  })

  it('stops conversion when the shared draft rejects a pending change', async () => {
    const callbacks = props(), onImportGlx = vi.fn()
    callbacks.onCommit.mockRejectedValueOnce(new Error('草稿已变化'))
    render(<PptxFileEditor {...callbacks} onImportGlx={onImportGlx} />)
    await ready()
    fireEvent.click(screen.getByRole('tab', { name: '设计' }))
    fireEvent.click(screen.getByLabelText('放映时隐藏此页'))
    fireEvent.click(screen.getByRole('tab', { name: '放映' }))
    fireEvent.click(screen.getByRole('button', { name: '从原件创建工程' }))
    expect(await screen.findByText('草稿已变化')).toBeVisible()
    expect(onImportGlx).not.toHaveBeenCalled()
    expect(opened[0].editor.isDirty()).toBe(true)
  })

  it('keeps the same quick-tool input focused during successive table size and cell-format commands', async () => {
    const callbacks = props(), ref = createRef<OfficeEditorHandle>(); render(<PptxFileEditor ref={ref} {...callbacks} />)
    const editor = await ready(), slideId = editor.doc.slideOrder[0]
    act(() => {
      editor.exec({ type: 'AddTable', slideId, rows: 2, cols: 2, rect: { x: 60, y: 200, w: 400, h: 150 } })
      if (editor.selection.kind !== 'elements') throw new Error('table selection expected')
      editor.select({ kind: 'table', id: editor.selection.ids[0], cells: [{ r: 0, c: 0 }] })
    })
    fireEvent.click(await screen.findByRole('button', { name: '更多对象与文字操作' }))
    const height = screen.getByRole('spinbutton', { name: '所选表格行高（厘米）' })
    height.focus()
    fireEvent.change(height, { target: { value: '2' } })
    expect(document.activeElement).toBe(height)
    expect(screen.getByRole('spinbutton', { name: '所选表格行高（厘米）' })).toBe(height)
    fireEvent.change(height, { target: { value: '2.5' } })
    expect(document.activeElement).toBe(height)
    expect(queryPptxTableSelection(editor, slideId)?.rows[0].height).toBeCloseTo(2.5 * 96 / 2.54)
    const quickTools = within(screen.getByRole('dialog', { name: '更多对象与文字操作' }))
    fireEvent.change(quickTools.getByLabelText('单元格填充颜色'), { target: { value: '#147d91' } })
    expect(quickTools.getByLabelText('单元格填充颜色')).toHaveValue('#147d91')
    fireEvent.change(screen.getByRole('combobox', { name: '单元格垂直对齐' }), { target: { value: 'middle' } })
    expect(queryPptxTableSelection(editor, slideId)?.vAlign).toBe('middle')
    await act(async () => { expect(await ref.current!.flush()).toBe(true) })
    expect(callbacks.onCommit).toHaveBeenCalledTimes(1)
    expect(editor.history.undoCount).toBe(0)
  })

  it('flushes the current draft before playing the selected page and returns to the page reached during playback', async () => {
    const callbacks = props(); render(<PptxFileEditor {...callbacks} />)
    const editor = await ready()
    fireEvent.click(screen.getByRole('button', { name: '新增幻灯片' }))
    expect(editor.doc.slideOrder).toHaveLength(2)
    expect(screen.getByRole('button', { name: '幻灯片 2' })).toHaveAttribute('aria-current', 'page')
    fireEvent.click(screen.getByRole('button', { name: '播放' }))
    await waitFor(() => expect(playback.props).toMatchObject({ initialSlide: 1, startPlaying: true }))
    expect(callbacks.onCommit).toHaveBeenCalledTimes(1)
    expect(playback.props?.bytes).toBe(callbacks.onCommit.mock.calls[0][1])
    act(() => playback.props?.onPageChange?.(0))
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '幻灯片 1' })).toHaveAttribute('aria-current', 'page'))
    expect(callbacks.onCommit).toHaveBeenCalledTimes(1)
    expect(callbacks.onUndo).not.toHaveBeenCalled()
    expect(editor.history.undoCount).toBe(0)
  })

  it('leaves both native history entry points to property fields and keeps slide history on the canvas', async () => {
    const callbacks = props()
    render(<PptxFileEditor {...callbacks} />)
    const editor = await ready(), id = editor.doc.slides[editor.doc.slideOrder[0]].children[0]
    act(() => editor.select({ kind: 'elements', ids: [id], enteredGroup: null }))
    fireEvent.click(screen.getByRole('button', { name: '精细属性' }))
    const field = await screen.findByLabelText('对象文字')
    const historyInput = (target: Element, inputType: string) =>
      fireEvent(target, new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType }))
    for (const target of [screen.getByRole('textbox', { name: '字体' }), field]) {
      target.focus()
      if (target === field) fireEvent.change(field, { target: { value: '属性草稿' } })
      expect(fireEvent.keyDown(target, { key: 'z', ctrlKey: true })).toBe(true)
      expect(fireEvent.keyDown(target, { key: 'y', ctrlKey: true })).toBe(true)
      expect(historyInput(target, 'historyUndo')).toBe(true)
      expect(historyInput(target, 'historyRedo')).toBe(true)
    }
    expect(field).toHaveValue('属性草稿')
    expect(callbacks.onUndo).not.toHaveBeenCalled()
    expect(callbacks.onRedo).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消当前输入' }))
    const canvas = screen.getByTestId('pptx-edit-surface').firstElementChild!
    await act(async () => { expect(historyInput(canvas, 'historyUndo')).toBe(false) })
    expect(callbacks.onUndo).toHaveBeenCalledOnce()
  })

  it.each(['pointerup', 'compositionend'])('loads only the latest deferred snapshot after %s releases the final blocker', async last => {
    const callbacks = props(), rendered = render(<PptxFileEditor {...callbacks} />)
    await ready()
    const canvas = screen.getByTestId('pptx-edit-surface').firstElementChild!
    fireEvent.pointerDown(canvas)
    fireEvent.compositionStart(canvas)
    rendered.rerender(<PptxFileEditor {...callbacks} snapshot={changed} />)
    expect(screen.queryByText(/当前人工草稿/)).toBeNull()
    if (last === 'pointerup') fireEvent.compositionEnd(canvas)
    else fireEvent.pointerCancel(window)
    rendered.rerender(<PptxFileEditor {...callbacks} snapshot={removed} />)
    expect(opened).toHaveLength(1)
    expect(canvas).toBeInTheDocument()
    if (last === 'pointerup') fireEvent.pointerUp(window)
    else fireEvent.compositionEnd(canvas)
    await waitFor(() => expect(opened).toHaveLength(2))
    const latest = opened[1].editor
    expect(latest.doc.slides[latest.doc.slideOrder[0]].children).toHaveLength(1)
    expect(callbacks.onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(callbacks.onCommit).not.toHaveBeenCalled()
    expect(screen.queryByText(/原件已由其他操作更新/)).toBeNull()
  })

  it('preserves a property draft across refresh, refuses a stale apply and loads the new content after cancel', async () => {
    const callbacks = props(), rendered = render(<PptxFileEditor {...callbacks} />), editor = await ready()
    const id = editor.doc.slides[editor.doc.slideOrder[0]].children[1]
    act(() => editor.select({ kind: 'elements', ids: [id], enteredGroup: null }))
    fireEvent.click(screen.getByRole('button', { name: '精细属性' }))
    fireEvent.change(await screen.findByRole('textbox', { name: '对象文字' }), { target: { value: '未提交的属性输入' } })
    rendered.rerender(<PptxFileEditor {...callbacks} snapshot={changed} />)
    expect(screen.getByRole('textbox', { name: '对象文字' })).toHaveValue('未提交的属性输入')
    expect(opened).toHaveLength(1)
    expect(callbacks.onDirtyChange).toHaveBeenLastCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: '应用修改' }))
    expect(await screen.findByText('属性输入基于旧版本，未覆盖新内容。请取消输入并重新选择对象。')).toBeInTheDocument()
    expect(callbacks.onEdit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消当前输入' }))
    await waitFor(() => expect(opened).toHaveLength(2))
    await waitFor(() => expect(callbacks.onDirtyChange).toHaveBeenLastCalledWith(false))
    expect(opened[1].editor.toSlide(opened[1].editor.doc.slideOrder[0]).elements.some(element => element.kind === 'shape' && element.text?.paragraphs.some(p => p.runs.some(r => r.text === '模型新内容')))).toBe(true)
  })

  it('retains the real dirty property panel when an external revision removes its object', async () => {
    const callbacks = props(), rendered = render(<PptxFileEditor {...callbacks} />), editor = await ready()
    const id = editor.doc.slides[editor.doc.slideOrder[0]].children[1]
    act(() => editor.select({ kind: 'elements', ids: [id], enteredGroup: null }))
    fireEvent.click(screen.getByRole('button', { name: '精细属性' }))
    fireEvent.change(await screen.findByRole('textbox', { name: '对象文字' }), { target: { value: '删除前的人工作品' } })
    expect(callbacks.onDirtyChange).toHaveBeenLastCalledWith(true)
    rendered.rerender(<PptxFileEditor {...callbacks} snapshot={removed} />)
    expect(screen.getByRole('textbox', { name: '对象文字' })).toHaveValue('删除前的人工作品')
    expect(callbacks.onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(opened).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '应用修改' }))
    expect(await screen.findByText('属性输入基于旧版本，未覆盖新内容。请取消输入并重新选择对象。')).toBeInTheDocument()
    expect(callbacks.onEdit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消当前输入' }))
    await waitFor(() => expect(opened).toHaveLength(2))
    expect(screen.queryByRole('textbox', { name: '对象文字' })).not.toBeInTheDocument()
    expect(callbacks.onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('routes object layer shortcuts through the same contiguous-selection commands as the toolbar', async () => {
    const callbacks = props(); render(<PptxFileEditor {...callbacks} />)
    const editor = await ready(), slideId = editor.doc.slideOrder[0]
    fireEvent.click(screen.getByRole('tab', { name: '插入' }))
    fireEvent.click(screen.getByRole('button', { name: '插入文本框' }))
    const ids = [...editor.doc.slides[slideId].children]
    act(() => editor.select({ kind: 'elements', ids: ids.slice(0, 2), enteredGroup: null }))
    fireEvent.keyDown(screen.getByTestId('pptx-edit-surface').firstElementChild!, { key: ']', code: 'BracketRight', ctrlKey: true })
    expect(editor.doc.slides[slideId].children).toEqual([ids[2], ids[0], ids[1]])
  })

  it('routes duplicate for structurally edited tables through the same native clipboard projection as the menu', async () => {
    const callbacks = props(); render(<PptxFileEditor {...callbacks} />)
    const editor = await ready(), slideId = editor.doc.slideOrder[0]
    act(() => {
      editor.exec({ type: 'AddTable', slideId, rows: 2, cols: 2, rect: { x: 60, y: 200, w: 400, h: 150 } })
      if (editor.selection.kind !== 'elements') throw new Error('table selection expected')
      editor.exec({ type: 'InsertColumn', id: editor.selection.ids[0] })
    })
    fireEvent.keyDown(screen.getByTestId('pptx-edit-surface').firstElementChild!, { key: 'd', code: 'KeyD', ctrlKey: true })
    expect(Object.values(editor.doc.elements).filter(record => record.src.kind === 'table')).toHaveLength(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps a canvas draft on external refresh and commits with the original CAS binding', async () => {
    const callbacks = props(), ref = createRef<OfficeEditorHandle>()
    callbacks.onCommit.mockRejectedValue(new Error('version conflict'))
    const rendered = render(<PptxFileEditor ref={ref} {...callbacks} />), editor = await ready()
    const id = editor.doc.slides[editor.doc.slideOrder[0]].children[0]
    act(() => editor.exec({ type: 'SetXfrm', id, x: 210 }))
    rendered.rerender(<PptxFileEditor ref={ref} {...callbacks} snapshot={changed} />)
    expect(opened).toHaveLength(1)
    await act(async () => { expect(await ref.current!.flush()).toBe(false) })
    expect(callbacks.onCommit).toHaveBeenCalledTimes(1)
    expect(callbacks.onCommit.mock.calls[0][0]).toEqual(original.binding)
    expect(editor.effectiveElement(id).x).toBe(210)
    expect(editor.isDirty()).toBe(true)
    expect(screen.getByText('version conflict')).toBeInTheDocument()
  })

  it('returns focus after a toolbar copy only if the user stayed in the editor', async () => {
    let finish!: () => void
    const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<><PptxFileEditor {...props()} /><input aria-label="助手输入" /></>)
    const editor = await ready(), id = editor.doc.slides[editor.doc.slideOrder[0]].children[0]
    act(() => editor.select({ kind: 'elements', ids: [id], enteredGroup: null }))
    const copy = screen.getByRole('button', { name: '复制对象（Ctrl+C）' })
    const assistant = screen.getByLabelText('助手输入')
    copy.focus()
    fireEvent.click(copy)
    expect(writeText).toHaveBeenCalledOnce()
    assistant.focus()
    await act(async () => finish())
    expect(assistant).toHaveFocus()
    copy.focus()
    fireEvent.click(copy)
    await act(async () => finish())
    expect(screen.getByTestId('pptx-edit-surface').firstElementChild).toHaveFocus()
    expect(editor.isDirty()).toBe(false)
  })

  it('does not cut a newly selected object when the clipboard write completes late', async () => {
    let finish!: () => void
    const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const callbacks = props(); render(<PptxFileEditor {...callbacks} />)
    const editor = await ready(), slideId = editor.doc.slideOrder[0], ids = [...editor.doc.slides[slideId].children]
    act(() => editor.select({ kind: 'elements', ids: [ids[0]], enteredGroup: null }))
    fireEvent.click(await screen.findByRole('button', { name: '更多对象与文字操作' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '更多对象与文字操作' })).getByRole('button', { name: '剪切对象（Ctrl+X）' }))
    expect(writeText).toHaveBeenCalledTimes(1)
    act(() => editor.select({ kind: 'elements', ids: [ids[1]], enteredGroup: null }))
    await act(async () => { finish(); await Promise.resolve() })
    expect(editor.doc.slides[slideId].children).toEqual(ids)
    expect(editor.isDirty()).toBe(false)
    expect(screen.getByRole('alert')).toHaveTextContent('对象已复制，尚未剪切')
  })

  it('refuses a late paste after the user changes the entered group without modifying the document', async () => {
    let finish!: (text: string) => void
    const readText = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } })
    const callbacks = props(); render(<PptxFileEditor {...callbacks} />)
    const editor = await ready(), slideId = editor.doc.slideOrder[0], ids = [...editor.doc.slides[slideId].children]
    act(() => editor.exec({ type: 'Group', ids }))
    if (editor.selection.kind !== 'elements') throw new Error('group selection expected')
    const group = editor.selection.ids[0]
    act(() => editor.select({ kind: 'elements', ids: [ids[0]], enteredGroup: group }))
    const payload = JSON.stringify(copyPptxObjects(editor, slideId)), count = Object.keys(editor.doc.elements).length
    fireEvent.click(screen.getByRole('button', { name: '粘贴对象（Ctrl+V）' }))
    act(() => editor.select({ kind: 'elements', ids: [group], enteredGroup: null }))
    await act(async () => { finish(payload); await Promise.resolve() })
    expect(Object.keys(editor.doc.elements)).toHaveLength(count)
    expect(screen.getByRole('alert')).toHaveTextContent('编辑目标已改变，请重新粘贴')
  })

  it('formats a newly selected text box without a caret, commits once and publishes its current shape reference', async () => {
    const callbacks = props(), ref = createRef<OfficeEditorHandle>(); render(<PptxFileEditor ref={ref} {...callbacks} />)
    const editor = await ready(), slideId = editor.doc.slideOrder[0]
    fireEvent.click(screen.getByRole('tab', { name: '插入' }))
    fireEvent.click(screen.getByRole('button', { name: '插入文本框' }))
    fireEvent.click(await screen.findByRole('button', { name: '更多对象与文字操作' }))
    expect(screen.getByRole('combobox', { name: '字号' })).toBeEnabled()
    expect(within(screen.getByRole('dialog', { name: '更多对象与文字操作' })).getByLabelText('文字颜色')).toHaveValue('#202124')
    fireEvent.change(screen.getByRole('combobox', { name: '字号' }), { target: { value: '40' } })
    fireEvent.click(screen.getByRole('button', { name: '加粗' }))
    await act(async () => { expect(await ref.current!.flush()).toBe(true) })
    expect(callbacks.onCommit).toHaveBeenCalledTimes(1)
    expect(editor.history.undoCount).toBe(0)
    const focus = callbacks.onFocusChange.mock.calls.at(-1)![0]
    expect(focus.part).toBe(editor.doc.slides[slideId].origin?.part)
    expect(focus.shapeIds).toHaveLength(1)
    const saved = inspectOfficeContent(callbacks.onCommit.mock.calls[0][1], 'pptx')
    if (saved.format !== 'pptx') throw new Error('PPT inspection expected')
    const shape = saved.slides[0].shapes.find(shape => shape.shapeId === focus.shapeIds[0])
    expect(shape?.text).toBe('双击编辑文字')
    expect(shape?.runs[0]?.[0]?.style.fontSize).toBe(40)
    expect(shape?.runs[0]?.[0]?.style.bold).toBe(true)
    expect(shape?.runs[0]?.[0]?.style.color).toBe('202124')
  })
})
