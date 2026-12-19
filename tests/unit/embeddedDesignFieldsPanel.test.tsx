import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { editDesignField, insertEmbeddedDesign, readEmbeddedDesign } from '../../src/renderer/composition/embeddedDesign'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { EmbeddedDesignFields, type EmbeddedDesignFieldsContext } from '../../src/renderer/ui/properties/EmbeddedDesignFields'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { useEmbeddedOfficeEditor } from '../../src/renderer/ui/workspaces/EmbeddedOfficeEditor'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import * as draw from '../../src/renderer/workbench/studio/designRender'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => {
  cleanup()
  useEditorStore.getState().courseBridge.dispose()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('opens the bound cell of an unplaced workbook from the selected poster layer and its field dialog', async ({ onTestFinished }) => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView') })
  }
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: projectEmbeddedWorkbook })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(draw, 'renderDesign').mockReturnValue(new Map())
  vi.spyOn(draw, 'designPng').mockImplementation(async () => new File(['png'], 'board.png', { type: 'image/png' }))
  const project = createBlankCourseProjectV10()
  const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: '说明', rows: [['先选场次']] }, { name: '场次', rows: [['入口', '名额'], ['西门', 16], ['东门', 21]] }] })
  const workbookVersion = resourceContentSha256(bytes)
  project.assets.book = { id: 'book', path: 'workbooks/book.xlsx', filename: '报名.xlsx', workbookVersion }
  const host = await createV10StoreHost(project, { assets: { book: bytes }, components: {} }, false)
  await useEditorStore.getState().connectCourseDocuments(host.api)
  const kernel = useEditorStore.getState().courseKernel
  const layer = newLayer('text', { name: '入口问题', text: '东门 21 人', width: 180, height: 80 })
  const board = { ...newDesign(), width: 400, height: 240, layers: [layer, newLayer('text', { x: 210, width: 150, text: '登记说明' })] }
  const id = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { board })
  await editDesignField(kernel, kernel.captureTarget(), id, { type: 'bind', layerId: layer.id, start: 3, text: '21',
    assetId: 'book', sheet: '场次', cell: 'B3' }, (await readEmbeddedDesign(kernel, id)).version, workbookVersion)
  const before = host.first.read().undoDepth
  function Poster() {
    const { open, editor } = useEmbeddedOfficeEditor(() => screen.getByTestId('poster'), host.first.documentId)
    return <div className="canvas-viewport"><div data-testid="poster"
      onDoubleClick={() => open(host.model().project.instances[id], { x: 80, y: 40 })} />{editor}
      <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
    </div>
  }
  render(<Poster />)
  const poster = screen.getByTestId('poster')
  Object.defineProperties(poster, { offsetWidth: { value: 400 }, offsetHeight: { value: 240 } })
  vi.spyOn(poster, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 240))
  vi.spyOn(poster.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 720))
  const openCell = async (value: string) => {
    const button = await screen.findByRole('button', { name: '编辑原表 · 场次!B3' }, { timeout: 4000 })
    // The canvas frame needs an observer to mount. Use the grid's jsdom fallback after that.
    vi.stubGlobal('ResizeObserver', undefined)
    fireEvent.click(button)
    const input = await screen.findByLabelText('单元格内容或公式', {}, { timeout: 5000 })
    expect(screen.getByRole('button', { name: '场次' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('转到单元格')).toHaveValue('B3')
    expect(input).toHaveValue(value)
    fireEvent.pointerDown(input)
    return input
  }
  fireEvent.doubleClick(poster)
  const input = await openCell('21')
  fireEvent.change(input, { target: { value: '22' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(screen.getByLabelText('图层文字')).toHaveValue('东门 22 人'))
  fireEvent.click(within(screen.getByTestId('embedded-workbook')).getByText('完成编辑'))
  await waitFor(() => expect(screen.queryByTestId('embedded-workbook')).toBeNull())
  fireEvent.click(screen.getByText('完成编辑'))
  await waitFor(() => expect(screen.queryByTestId('embedded-design')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: '关联内嵌 Excel' }))
  fireEvent.change(await screen.findByLabelText('文字图层'), { target: { value: layer.id } })
  await openCell('22')
  expect(host.first.read().undoDepth).toBe(before + 1)
}, 15000)

it('previews and binds only a selected fragment on a visible text layer and keeps manual text when detaching', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  const headline = newLayer('text', { name: '标题', text: '满 70% 成行，去年也是 70%' })
  const locked = newLayer('text', { name: '锁定脚注', text: '2026', locked: true })
  const board = { ...newDesign(), layers: [headline, locked, newLayer('rectangle'),
    newLayer('text', { name: '隐藏', hidden: true }), newLayer('text', { name: '透明', opacity: 0 })] }
  const links: EmbeddedDesignFieldsContext['links'] = {}
  let version = 'initial'
  const inspect = vi.fn(async () => ({ board: structuredClone(board), version }))
  const apply = vi.fn<EmbeddedDesignFieldsContext['apply']>(async change => {
    if (change.type === 'unlink') { delete links[change.layerId]; return }
    const { assetId, sheet, cell, text, start } = change
    const prefix = headline.text.slice(0, start), suffix = headline.text.slice(start + text.length)
    links[change.layerId] = { assetId, sheet, cell, text: { prefix, suffix, lastValue: '75%' } }
    headline.text = prefix + '75%' + suffix
    version = 'changed'
  })
  render(<EmbeddedDesignFields context={{ books: [{ assetId: 'book', name: '报名.xlsx' }], inspect, apply, links,
    workbook: async () => ({ binding: { path: 'glx:book', fileVersion: 'book-1', bindingVersion: 1 }, bytes: new Uint8Array(),
      history: { entries: [], undoDepth: 0, redoDepth: 0 }, inspection: { format: 'xlsx', sheets: [
        { name: '原表', hiddenColumns: [{ min: 5, max: 5 }],
          cells: [{ cell: 'E1', value: 12 }, ...Array.from({ length: 100 }, (_, i) => ({ cell: 'A' + (i + 2), value: i })),
            { cell: 'F1', value: .75, display: '75%' }] },
      ] } }) }} />)
  const button = (name: string) => screen.getByRole('button', { name })
  const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.click(button('关联内嵌 Excel'))
  expect((await screen.findByLabelText('文字图层') as HTMLSelectElement).options).toHaveLength(2)
  change('文字图层', locked.id)
  expect(screen.queryByRole('button', { name: '关联所选文字' })).toBeNull()
  expect(screen.getByText(/此图层已锁定/)).toBeVisible()
  change('文字图层', headline.id)
  await screen.findByRole('option', { name: '原表' })
  const target = screen.getByLabelText('选取关联文字') as HTMLTextAreaElement
  target.focus()
  target.setSelectionRange(2, 5)
  fireEvent.select(target)
  change('单元格', 'E1')
  expect(button('关联所选文字')).toBeDisabled()
  expect(screen.getByLabelText<HTMLInputElement>('单元格').list?.options).toHaveLength(100)
  fireEvent.click(button('从表中点选'))
  expect(screen.queryByRole('gridcell', { name: 'E1 12' })).toBeNull()
  fireEvent.click(screen.getByRole('gridcell', { name: 'F1 75%' }))
  expect(screen.getByLabelText('单元格')).toHaveValue('E1')
  fireEvent.click(button('使用选区'))
  expect(screen.getByLabelText('单元格')).toHaveValue('F1')
  expect(apply).not.toHaveBeenCalled()
  change('单元格', '$f$1')
  expect(screen.getByLabelText('更新后')).toHaveTextContent('满 75% 成行，去年也是 70%')
  fireEvent.click(button('关联所选文字'))
  expect(await screen.findByText(/报名.xlsx · 原表!F1/)).toBeVisible()
  expect(apply).toHaveBeenCalledWith({ type: 'bind', layerId: headline.id, start: 2, text: '70%',
    assetId: 'book', sheet: '原表', cell: 'F1' }, 'initial', 'book-1')
  headline.text = '满 80% 成行，去年也是 70%'
  version = 'manual'
  fireEvent.click(button('重新读取'))
  expect(await screen.findByText(/图层文字已手改/)).toBeVisible()
  fireEvent.click(button('断开'))
  expect(await screen.findByLabelText('选取关联文字')).toHaveValue(headline.text)
  expect(apply).toHaveBeenLastCalledWith({ type: 'unlink', layerId: headline.id }, 'manual', undefined)
  fireEvent.click(button('关闭'))
  expect(screen.queryByRole('dialog')).toBeNull()
})
