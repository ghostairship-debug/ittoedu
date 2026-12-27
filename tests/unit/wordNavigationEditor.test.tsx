import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import { WordDocumentOutline } from '../../src/renderer/documentFiles/office/WordDocumentNavigation'
import { wordParagraphs } from '../../src/renderer/documentFiles/office/wordEditorModel'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
function fixture(): OfficeDocumentSnapshot {
  return { binding: { path: 'C:/outline.docx', bindingVersion: 1, fileVersion: 'original' }, bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] }, inspection: { format: 'docx', tables: [],
    paragraphs: ['首个自定义标题', 'Body paragraph', '深层标题'].map((text, index) => ({ index, text, runs: [{ text, style: {} }], editable: true, structureEditable: true })),
    body: [0, 1, 2].map(index => ({ type: 'paragraph' as const, index })), outline: [{ index: 0, level: 0 }, { index: 2, level: 4 }] } }
}
function captureKernel() {
  const original = wordKernel.createWordEditor; let kernel!: ReturnType<typeof original>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => { kernel = original(...args); kernel.view.setProps({ handleScrollToSelection: () => true }); return kernel })
  return () => kernel
}
describe('Word outline navigation and caret break controls', () => {
  it('starts a plain draft with the outline closed, keeps manual choices and leaves section navigation available', () => {
    const draft = fixture()
    if (draft.inspection.format !== 'docx') throw new Error('Expected Word sample')
    draft.inspection.outline = []
    const ui = (snapshot: OfficeDocumentSnapshot) => <DocxFileEditor snapshot={snapshot} name="笔记.docx"
      onEdit={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />
    const view = render(ui(draft))
    const toggle = screen.getByRole('button', { name: '文档大纲' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    view.rerender(ui({ ...draft }))
    expect(screen.getByRole('navigation', { name: '文档大纲' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '收起文档大纲' }))
    view.rerender(ui(fixture()))
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    view.unmount()
    draft.inspection.sections = [0, 1].map(index => ({ index, width: 210, height: 297, orientation: 'portrait',
      margins: { top: 20, bottom: 20, left: 20, right: 20 } }))
    render(ui(draft))
    expect(screen.getByRole('button', { name: '定位第 2 节' })).toBeVisible()
  })

  it('scrolls only the heading list on chapter change and leaves focus and manual scrolling intact', () => {
    const ui = (paragraph: number) => <><input aria-label="正文" />
      <WordDocumentOutline entries={[{ index: 0, level: 0, text: '第一页' }, { index: 99, level: 0, text: '第十二页' }]}
        sections={[]} paragraph={paragraph} onNavigate={vi.fn()} onSection={vi.fn()} onClose={vi.fn()} /></>
    const view = render(ui(0)), body = screen.getByLabelText('正文')
    const scroll = screen.getByRole('list').parentElement!
    scroll.getBoundingClientRect = () => new DOMRect(0, 100, 160, 250)
    const last = screen.getByRole('button', { name: '定位标题：第十二页' })
    last.getBoundingClientRect = () => new DOMRect(0, 700 - scroll.scrollTop, 160, 30)
    body.focus()
    view.rerender(ui(100))
    expect(last).toHaveAttribute('aria-current', 'location')
    expect(scroll.scrollTop).toBe(380)
    expect(body).toHaveFocus()
    scroll.scrollTop = 80
    view.rerender(ui(101))
    expect(scroll.scrollTop).toBe(80)
  })

  it('provides keyboard and filtered heading navigation with the current heading identified', () => {
    const onNavigate = vi.fn()
    render(<WordDocumentOutline entries={[{ index: 0, level: 0, text: '总览' }, { index: 4, level: 4, text: '第五级标题' }]} sections={[]} paragraph={5} onNavigate={onNavigate} onSection={vi.fn()} onClose={vi.fn()} />)
    const first = screen.getByRole('button', { name: '定位标题：总览' }), second = screen.getByRole('button', { name: '定位标题：第五级标题' })
    expect(second).toHaveAttribute('aria-current', 'location'); first.focus(); fireEvent.keyDown(first, { key: 'ArrowDown' }); expect(second).toHaveFocus()
    fireEvent.click(second); expect(onNavigate).toHaveBeenCalledWith(4)
    fireEvent.change(screen.getByLabelText('筛选大纲标题'), { target: { value: '第五级' } }); expect(screen.queryByRole('button', { name: '定位标题：总览' })).toBeNull()
  })

  it('scrolls to the next matching heading from the find field after editing a filtered heading', () => {
    const getKernel = captureKernel()
    render(<DocxFileEditor snapshot={fixture()} name="outline.docx" onEdit={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const view = getKernel().view
    fireEvent.change(screen.getByLabelText('筛选大纲标题'), { target: { value: '标题' } })
    fireEvent.click(screen.getByRole('button', { name: '定位标题：首个自定义标题' }))
    const end = wordParagraphs(view.state.doc)[0].to
    act(() => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)).insertText('（补访）')) })
    fireEvent.click(screen.getByRole('button', { name: '查找替换' }))
    const find = screen.getByLabelText('查找文字'), scroll = vi.fn(() => true)
    find.focus()
    fireEvent.change(find, { target: { value: '标题' } })
    view.setProps({ handleScrollToSelection: scroll })
    fireEvent.keyDown(find, { key: 'Enter' })
    expect(view.dom).toHaveFocus()
    expect(scroll).toHaveBeenCalled()
    const paragraphs = wordParagraphs(view.state.doc)
    expect(view.state.selection.to).toBe(paragraphs[2].to)
    expect(paragraphs[0].node.textContent).toBe('首个自定义标题（补访）')
  })

  it('uses the destination page for outline and search jumps, then follows manual scrolling again', () => {
    const getKernel = captureKernel()
    const { container } = render(<DocxFileEditor snapshot={fixture()} name="outline.docx" onEdit={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const { view } = getKernel(), pagination = vi.mocked(wordKernel.createWordEditor).mock.calls[0][2].pagination!
    const viewport = container.querySelector<HTMLElement>('.office-leaf-scroll')!
    Object.defineProperty(viewport, 'clientHeight', { value: 500 })
    const pages = wordParagraphs(view.state.doc).map(({ from, to }, index) => ({ index, from: from - 1, to: to + 1, top: 800 * index }))
    act(() => pagination.changed({ version: pagination.read().version, status: 'paginated', pages, spaces: [],
      geometry: { width: 500, height: 780, gap: 20, top: 20, bottom: 20, left: 20, right: 20, contentWidth: 460, contentHeight: 740 } }))
    for (const page of pages) {
      const shell = container.querySelector<HTMLElement>(`[data-word-editing-page="${page.index + 1}"]`)!
      shell.getBoundingClientRect = () => new DOMRect(0, page.top - viewport.scrollTop, 500, 780)
    }
    const checkPage = (page: number) => { fireEvent.scroll(viewport); expect(screen.getByLabelText('转到编辑页')).toHaveValue(page) }
    viewport.scrollTop = 1350
    checkPage(2)
    fireEvent.click(screen.getByRole('button', { name: '定位标题：深层标题' }))
    checkPage(3)
    fireEvent.click(screen.getByRole('button', { name: '上一编辑页' }))
    checkPage(2)
    fireEvent.click(screen.getByRole('button', { name: '查找替换' }))
    const find = screen.getByLabelText('查找文字')
    find.focus()
    fireEvent.change(find, { target: { value: '标题' } })
    viewport.scrollTop = 1350
    fireEvent.keyDown(find, { key: 'Enter' })
    checkPage(3)
    viewport.scrollTop = 750
    checkPage(2)
    // A backwards hit at the foot of page one must not snap back to its top.
    fireEvent.keyDown(view.dom, { key: 'F3', shiftKey: true })
    checkPage(1)
    expect(viewport.scrollTop).toBeGreaterThan(600)
  })

  it('uses the original paragraph index for navigation and publishes an exact caret page-break request', async () => {
    const getKernel = captureKernel(), original = fixture(), onEdit = vi.fn(async () => original)
    render(<DocxFileEditor snapshot={original} name="outline.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const view = getKernel().view, paragraphs = wordParagraphs(view.state.doc)
    const scroll = vi.fn(() => true)
    view.setProps({ handleScrollToSelection: scroll })
    const filter = screen.getByLabelText('筛选大纲标题')
    filter.focus()
    fireEvent.change(filter, { target: { value: '深层' } })
    fireEvent.click(screen.getByRole('button', { name: '定位标题：深层标题' }))
    expect(view.dom).toHaveFocus()
    expect(scroll).toHaveBeenCalled()
    expect(view.state.selection.from).toBe(paragraphs[2].from)
    act(() => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, paragraphs[1].from + 4))); view.focus() })
    fireEvent.keyDown(view.dom, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0]).toEqual([original.binding, { format: 'docx', edits: [{ type: 'insertBreak', index: 1, offset: 4, kind: 'page' }] }])
  })
})
