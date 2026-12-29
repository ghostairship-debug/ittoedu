import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import { OfficeSelectionHost } from '../../src/renderer/documentFiles/office/OfficeSelectionTools'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import { wordImageContext } from '../../src/renderer/documentFiles/office/wordImageContext'
import { wordParagraphs } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { officeFocus, OfficeFocusController, type OfficeFocusLocation } from '../../src/renderer/workbench/officeFocus'
import { captureFileContext, fileFocusReference, fileReferenceLabel, fileReferenceLocation, fileScopeOptions, refreshFileContextVersions } from '../../src/renderer/workbench/composerFileReferences'
import { executionFileContextSchema } from '../../src/shared/workbench/fileContext'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { inspectDocxImages } from '../../src/main/workbench/office/docxImages'
import { OfficePackage, NS, descendants } from '../../src/main/workbench/office/officePackage'

beforeEach(() => { vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(100, 150, 600, 400)) })
afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); vi.restoreAllMocks() })
const path = 'C:/image-context.docx', imageName = 'diagram.png', part = 'word/media/exact-native-picture.png'
function snapshot(version = 1, image = { name: imageName, part }): OfficeDocumentSnapshot {
  const paragraphs = ['Before image', 'abc image paragraph', 'After image'].map((text, index) => ({ index, text, editable: true, structureEditable: true, runs: [{ text, style: {} }],
    ...(index === 1 ? { images: [{ index: 0, ...image, width: 40, height: 20, offset: 3, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] } : {}) }))
  return { binding: { path, fileVersion: `office-draft:images:${version}`, bindingVersion: version }, bytes: new Uint8Array(), history: { undoDepth: version - 1, redoDepth: 0, entries: [] },
    inspection: { format: 'docx', paragraphs, tables: [], body: paragraphs.map(({ index }) => ({ type: 'paragraph', index })) } }
}
function mount() {
  const create = wordKernel.createWordEditor
  let kernel!: ReturnType<typeof create>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => { kernel = create(...args); kernel.view.setProps({ handleScrollToSelection: () => true }); return kernel })
  const onEdit = vi.fn(), onFocusChange = vi.fn((focus: OfficeFocusLocation) => officeFocus.updateLocation(path, focus)), prepare = vi.fn(async () => true)
  officeFocus.setOpenFiles([{ format: 'docx', ...snapshot().binding }], path)
  const props = { name: 'image-context.docx', onEdit, onUndo: vi.fn(), onRedo: vi.fn(), onFocusChange }
  const ui = (value = snapshot()) => <OfficeSelectionHost.Provider value={{ path, prepare }}><DocxFileEditor snapshot={value} {...props} /></OfficeSelectionHost.Provider>
  const rendered = render(ui())
  fireEvent.click(screen.getByRole('tab', { name: '插入' }))
  return { get kernel() { return kernel }, onEdit, onFocusChange, prepare, rendered, ui }
}
async function clickPicture() {
  await act(async () => { fireEvent.mouseDown(screen.getByRole('img', { name: imageName }), { button: 0 }); await Promise.resolve() })
}

describe('Word image context without an object write grant', () => {
  it('uses the resolved relationship target, never the picture name or data URL as media identity', () => {
    const wp = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', pic = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
    const pkg = new OfficePackage(zipSync({
      '_rels/.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="main" Type="${NS.officeRelationship}/officeDocument" Target="word/document.xml"/></Relationships>`),
      'word/document.xml': strToU8(`<w:document xmlns:w="${NS.word}" xmlns:r="${NS.officeRelationship}" xmlns:wp="${wp}" xmlns:a="${NS.drawing}" xmlns:pic="${pic}"><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="1440000" cy="720000"/><wp:docPr name="different-name.png"/><pic:pic><a:blip r:embed="exact"/></pic:pic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`),
      'word/_rels/document.xml.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="exact" Type="${NS.officeRelationship}/image" Target="media/exact-native-picture.png"/></Relationships>`),
      [part]: new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]),
    }))
    const body = descendants(pkg.xml(pkg.main()), NS.word, 'body')[0]
    const image = [...inspectDocxImages(pkg, body).values()][0][0]
    expect(image).toMatchObject({ index: 0, name: 'different-name.png', part, width: 40, height: 20 })
    expect(pkg.changed.size).toBe(0)
  })

  it('offers automatic and explicit image references, keeping fixed image indices at their captured version', () => {
    const controller = new OfficeFocusController(), first = snapshot().binding
    controller.setOpenFiles([{ format: 'docx', ...first }], path)
    controller.updateLocation(path, { image: 0, paragraph: 1, imageName, part })
    const automatic = fileFocusReference(controller.current())!, pinned = fileFocusReference(controller.current(), 'object', true)!
    expect(automatic).toMatchObject({ scope: 'object', focus: { image: 0, paragraph: 1, imageName, part } })
    expect(fileReferenceLabel(automatic)).toBe('图片 1 · diagram.png')
    expect(fileReferenceLocation(automatic)).toContain('第 2 段，word/media/exact-native-picture.png')
    expect(fileScopeOptions(path, controller.current())).toContainEqual({ id: 'object', label: '当前图片', available: true })
    expect(fileFocusReference(controller.current(), 'paragraph')?.focus).toEqual({ paragraph: 1 })
    const captured = captureFileContext(controller.capture(), [pinned], new Set())
    const next = snapshot(2).binding
    controller.setOpenFiles([{ format: 'docx', ...next }], path)
    expect(controller.current()?.focus).toBeUndefined()
    controller.updateLocation(path, { paragraph: 2 })
    const refreshed = refreshFileContextVersions(captured, controller.capture())
    expect(refreshed.references[0]).toEqual(pinned)
    const withdrawn = captureFileContext(controller.capture(), [], new Set(), { file: automatic })
    const requeued = refreshFileContextVersions(withdrawn, controller.capture())
    expect(requeued.references).toEqual([automatic])
    expect(requeued.openFiles[0]).toMatchObject({ fileVersion: next.fileVersion, bindingVersion: 2 })
    expect(refreshed.openFiles[0]).toMatchObject({ fileVersion: next.fileVersion, bindingVersion: 2 })
    expect(refreshed.openFiles[0].focus).toBeUndefined()
    expect(captureFileContext(controller.capture(), [pinned], new Set()).references[0]).toEqual(pinned)
    expect(fileFocusReference(controller.current())?.scope).toBe('paragraph')
    expect(fileScopeOptions(path, controller.current())).toContainEqual({ id: 'object', label: '当前图片', available: false })
    controller.updateLocation(path, { image: 1, paragraph: 2, imageName, part })
    expect(fileFocusReference(controller.current(), 'object', true)).toMatchObject({ fileVersion: next.fileVersion, bindingVersion: 2, focus: { image: 1, paragraph: 2 } })
    expect(controller.updateBinding(path, snapshot(3).binding)).toBe(true)
    expect(controller.current()?.focus).toBeUndefined()
    expect(executionFileContextSchema.safeParse(refreshed).success).toBe(true)
    expect(executionFileContextSchema.safeParse({ openFiles: [], references: [{ ...pinned, focus: { image: -1 } }] }).success).toBe(false)
  })

  it('publishes an image after the PM text-anchor transaction and opens an object-context card without strict scope', async () => {
    const f = mount(), opened = vi.spyOn(elementCards, 'openOffice')
    await clickPicture()
    expect(f.onFocusChange).toHaveBeenLastCalledWith({ image: 0, paragraph: 1, imageName, part })
    expect(screen.getByRole('combobox', { name: '文档图片' })).toHaveValue('0')
    expect(screen.getByRole('tab', { name: '图片格式' })).toBeVisible()
    expect(wordImageContext(f.kernel.view.state)).toMatchObject({ scope: 'object', focus: { image: 0, paragraph: 1, imageName, part } })
    expect(wordImageContext(f.kernel.view.state)?.editScope).toBeUndefined()
    const bar = await screen.findByRole('toolbar', { name: '选中内容快捷工具' })
    expect(within(bar).queryByRole('button', { name: '加粗' })).toBeNull()
    expect(within(bar).getByRole('button', { name: '图片尺寸' })).toBeEnabled()
    fireEvent.click(within(bar).getByRole('button', { name: 'AI 修改' }))
    const card = screen.getByRole('dialog', { name: 'AI 修改：图片 1 · diagram.png' })
    expect(within(card).getByRole('checkbox', { name: '仅修改此选区' })).toBeDisabled()
    expect(within(card).getByRole('checkbox', { name: '仅修改此选区' })).not.toBeChecked()
    const capture = await opened.mock.calls[0][1](false)
    expect(capture.fileContext.references[0]).toMatchObject({ scope: 'object', focus: { image: 0, paragraph: 1, imageName, part }, pinned: true })
    expect(capture.fileContext.officeCard?.selection).toBeUndefined()
    expect(capture.fileContext.officeCard?.restrictToSelection).toBe(false)
    expect(f.onEdit).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: '关闭 AI 卡' })) })
  })

  it('selects from the image list, then returns to paragraph context even at the same text anchor', async () => {
    const f = mount()
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: '文档图片' }), { target: { value: '0' } }) })
    expect(f.onFocusChange).toHaveBeenLastCalledWith({ image: 0, paragraph: 1, imageName, part })
    const paragraph = screen.getByRole('textbox', { name: '第 2 段' })
    // Exercise the real plugin event chain without jsdom's missing caret geometry.
    const event = new MouseEvent('mousedown', { bubbles: true, button: 0 })
    Object.defineProperty(event, 'target', { value: paragraph })
    act(() => { f.kernel.view.someProp('handleDOMEvents', handlers => handlers.mousedown?.(f.kernel.view, event)) })
    expect(f.onFocusChange).toHaveBeenLastCalledWith({ paragraph: 1 })
    expect(screen.getByRole('combobox', { name: '文档图片' })).toHaveValue('')
    expect(f.kernel.view.dom.querySelector('[data-selected]')).toBeNull()
    await waitFor(() => expect(within(screen.getByRole('toolbar', { name: '选中内容快捷工具' })).getByRole('button', { name: '加粗' })).toBeEnabled())
    await clickPicture()
    act(() => f.kernel.focusParagraph(2))
    expect(f.onFocusChange).toHaveBeenLastCalledWith({ paragraph: 2 })
    expect(wordImageContext(f.kernel.view.state)).toBeNull()
    expect(f.onEdit).not.toHaveBeenCalled()
  })

  it('clears image context on a version reset and requires reselection before reusing an index', async () => {
    const f = mount(); await clickPicture()
    fireEvent.click(screen.getByRole('tab', { name: '图片格式' }))
    expect(screen.getByRole('spinbutton', { name: '图片宽（毫米）' })).toBeVisible()
    const next = snapshot(2, { name: 'replacement.png', part: 'word/media/replacement.png' })
    act(() => f.rendered.rerender(f.ui(next)))
    expect(screen.queryByRole('tab', { name: '图片格式' })).toBeNull()
    expect(screen.getByRole('tab', { name: '开始' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: '插入' }))
    expect(f.onFocusChange.mock.lastCall?.[0].image).toBeUndefined()
    expect(screen.getByRole('combobox', { name: '文档图片' })).toHaveValue('')
    expect(wordImageContext(f.kernel.view.state)).toBeNull()
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: '文档图片' }), { target: { value: '0' } }) })
    expect(f.onFocusChange).toHaveBeenLastCalledWith({ image: 0, paragraph: 1, imageName: 'replacement.png', part: 'word/media/replacement.png' })
  })

  it('recognizes the same Windows image source across slash and case changes with a retained draft', async () => {
    const f = mount(), next = snapshot()
    act(() => { const paragraph = wordParagraphs(f.kernel.view.state.doc)[0]; f.kernel.view.dispatch(f.kernel.view.state.tr.insertText(' draft', paragraph.to)) })
    next.binding.path = 'c:\\IMAGE-Context.docx'
    f.rendered.rerender(f.ui(next))
    await clickPicture()
    expect(f.onFocusChange.mock.lastCall?.[0]).toMatchObject({ image: 0, part })
    expect(screen.getByRole('textbox', { name: '第 1 段' })).toHaveTextContent('Before image draft')
    expect(f.onEdit).not.toHaveBeenCalled()
  })

  it('does not publish an old image under a newer external binding while local text is retained', async () => {
    const f = mount()
    act(() => { const paragraph = wordParagraphs(f.kernel.view.state.doc)[0]; f.kernel.view.dispatch(f.kernel.view.state.tr.insertText(' draft', paragraph.to)) })
    await clickPicture()
    act(() => f.rendered.rerender(f.ui(snapshot(2))))
    expect(screen.getByRole('textbox', { name: '第 1 段' })).toHaveTextContent('Before image draft')
    expect(f.onFocusChange.mock.lastCall?.[0].image).toBeUndefined()
    await clickPicture()
    expect(f.onFocusChange.mock.lastCall?.[0].image).toBeUndefined()
    expect(screen.getByRole('combobox', { name: '文档图片' })).toHaveValue('')
    expect(f.kernel.view.dom.querySelector('[data-selected]')).toBeNull()
    expect(f.onEdit).not.toHaveBeenCalled()
  })
})
