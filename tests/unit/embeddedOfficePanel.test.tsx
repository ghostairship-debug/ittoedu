import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { insertEmbeddedDesign } from '../../src/renderer/composition/embeddedDesign'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { ElementsTab } from '../../src/renderer/ui/ElementsTab'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { packDesign, unpackDesign } from '../../src/renderer/workbench/studio/designArchive'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { createComponentContainerInstance } from '../../src/shared/contracts/component-platform/project'
import type { ExtractOfficeRequest } from '../../src/shared/workbench/embeddedOffice'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

// The real image rasterizer runs in Chromium. jsdom has no canvas.
vi.mock('../../src/renderer/workbench/studio/designRender', () => ({
  designPng: async () => new File(['png'], 'board.png', { type: 'image/png' }),
}))

const state = () => useEditorStore.getState()
afterEach(() => {
  cleanup()
  state().courseBridge.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

it('sets and removes an illustration jump only on the selected placement of a shared design', async () => {
  const project = createBlankCourseProjectV10()
  const next = createComponentContainerInstance({ id: 'meeting', kind: 'slide', title: '家校说明会', childIds: [],
    designSize: { width: 1280, height: 720 } }, project.instances[project.rootIds[0]].definitionId)
  const host = await createV10StoreHost({ ...project, instances: { ...project.instances, [next.id]: next },
    rootIds: [...project.rootIds, next.id] }, undefined, false)
  await state().connectCourseDocuments(host.api)
  const kernel = state().courseKernel
  const illustration = newLayer('image', { name: '春游插画', image: new Blob(['map'], { type: 'image/png' }), locked: true })
  const subtitle = newLayer('text', { name: '说明文字', hidden: true })
  const board = { ...newDesign(), layers: [illustration, subtitle, newLayer('ellipse'), newLayer('rectangle')] }
  const original = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { board })
  const view = (id: string) => host.model().project.instances[id].authoring!.designView!
  const id = await insertEmbeddedDesign(kernel, kernel.captureTarget(), { assetId: view(original).assetId })
  render(<Inspector />)
  const panel = within(await screen.findByLabelText('内嵌分层设计'))
  fireEvent.click(panel.getByText('图层跳转'))
  const layers = await panel.findByLabelText('点击图层')
  expect(within(layers).getAllByRole('option')).toHaveLength(4)
  fireEvent.change(layers, { target: { value: subtitle.id } })
  expect(panel.getByText(/图层隐藏或完全透明/)).toBeVisible()
  fireEvent.change(layers, { target: { value: illustration.id } })
  expect(panel.getByText(/仅对当前展示位置生效/)).toBeVisible()
  const apply = panel.getByRole('button', { name: '设置跳转' })
  expect(apply).toBeDisabled()
  const target = panel.getByLabelText('目标演示页')
  expect(within(target).getByRole('option', { name: '第 2 页 · 家校说明会' })).toHaveValue(next.id)
  fireEvent.change(target, { target: { value: next.id } })
  fireEvent.click(apply)
  const remove = await panel.findByRole('button', { name: '移除跳转' })
  expect(view(id).layerJumps).toEqual({ [illustration.id]: next.id })
  expect(view(original).layerJumps).toBeUndefined()
  await waitFor(() => expect(remove).toBeEnabled())
  fireEvent.click(remove)
  await waitFor(() => expect(view(id).layerJumps?.[illustration.id]).toBeUndefined())
  expect(view(id).assetId).toBe(view(original).assetId)
})

it('shares a layered design, creates an independent copy and exports editable JSON', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  const exported = vi.fn(async (_input: { bytes: Uint8Array; extension: string }) => true)
  vi.stubGlobal('desktopAPI', { exportBinary: exported })
  render(<><ElementsTab onAddImage={() => {}} /><Inspector /></>)
  fireEvent.change(screen.getByLabelText('搜索元素内容'), { target: { value: '分层设计' } })
  const current = () => host.model().project.instances[state().courseView.selectedInstanceId!]
  const click = async (name: string) => {
    const button = screen.getByRole('button', { name })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
  }
  const bytes = await packDesign({ ...newDesign(), name: '集合地点', layers: [
    newLayer('rectangle'), newLayer('text', { text: '从校门出发' }),
  ] })
  const file = new File([Uint8Array.from(bytes)], '集合地点.design.json')
  fireEvent.change(screen.getByLabelText('选择 设计 JSON 文件'), { target: { files: [file] } })
  await screen.findByLabelText('内嵌分层设计')
  expect(screen.queryByText('工作空间关联')).toBeNull()
  const original = current().authoring!.designView!.assetId
  await click('共享原件')
  await screen.findByText(/2 个视图共享原件/)
  expect(current().authoring?.designView?.assetId).toBe(original)
  await click('独立副本')
  await waitFor(() => expect(screen.queryByRole('alert')?.textContent ?? Object.keys(host.model().project.assets).length).toBe(2))
  expect(current().authoring!.designView!.assetId).not.toBe(original)
  await click('取出设计 JSON')
  await waitFor(() => expect(exported).toHaveBeenCalledOnce())
  expect(exported.mock.calls[0][0].extension).toBe('json')
  const board = await unpackDesign(new Blob([Uint8Array.from(exported.mock.calls[0][0].bytes)]))
  expect(board.layers).toMatchObject([{ type: 'rectangle' }, { type: 'text', text: '从校门出发' }])
  await click('新建设计')
  await waitFor(() => expect(Object.keys(host.model().project.assets)).toHaveLength(3))
})

it('inserts current Word and PPT drafts, shares or copies the source, and shows the chosen text or slide', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  const word = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '周五出发' }, { type: 'paragraph', text: '自带水壶' }] })
  const ppt = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '集合' }, { title: '上车' }] })
  const prepareOfficeFiles = vi.fn(async () => true)
  const tabs = [
    { id: 'doc', kind: 'word' as const, path: 'D:/课件/通知.docx', name: '通知.docx', lesson: null, dirty: true },
    { id: 'ppt', kind: 'presentation' as const, path: 'D:/课件/行程.pptx', name: '行程.pptx', lesson: null, dirty: true },
  ]
  const extract = vi.fn(async (_input: ExtractOfficeRequest) => true)
  vi.stubGlobal('desktopAPI', { embeddedOffice: projectEmbeddedOffice, extractOffice: extract,
    officeDocument: async () => projectEmbeddedOffice({ id: 'doc', format: 'docx', bytes: word.bytes }),
    pptxPreview: async () => projectEmbeddedOffice({ id: 'ppt', format: 'pptx', bytes: ppt.bytes }) })
  render(<WorkspaceMediaSourceProvider directory="D:/课件" workbookTabs={{ tabs, prepareOfficeFiles }}>
    <XlsxCourseTables><ElementsTab onAddImage={() => {}} /><Inspector /></XlsxCourseTables>
  </WorkspaceMediaSourceProvider>)
  const current = () => host.model().project.instances[state().courseView.selectedInstanceId!]
  const html = () => (current().data as { html: string }).html
  const search = (value: string) => fireEvent.change(screen.getByLabelText('搜索元素内容'), { target: { value } })
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  search('DOCX')
  click('插入当前稿')
  fireEvent.change(await screen.findByLabelText('显示范围'), { target: { value: 'part' } })
  expect(within(screen.getByLabelText('内嵌 Word 文档')).getByText('工作空间关联')).toBeInTheDocument()
  expect(prepareOfficeFiles).toHaveBeenCalledWith([tabs[0].path])
  fireEvent.change(screen.getByLabelText('起始段落'), { target: { value: '2' } })
  click('更新当前视图')
  await waitFor(() => expect(html()).not.toContain('周五出发'))
  expect(html()).toContain('自带水壶')
  const shared = current().authoring!.officeView!
  fireEvent.change(screen.getByLabelText('已有 Word 文档'), { target: { value: shared.assetId } })
  click('共享原件')
  await screen.findByText(/2 个视图共享原件/)
  expect(current().authoring?.officeView).toEqual(shared)
  click('独立副本')
  await waitFor(() => expect(current().authoring?.officeView?.assetId).not.toBe(shared.assetId))
  expect(html()).not.toContain('周五出发')
  click('取出 DOCX 文件')
  await waitFor(() => expect(extract).toHaveBeenCalledOnce())
  expect(inspectOfficeContent(extract.mock.calls[0][0].bytes, 'docx')).toMatchObject({
    paragraphs: [{ text: '周五出发' }, { text: '自带水壶' }],
  })

  search('PPTX')
  click('插入当前稿')
  const dialog = within(await screen.findByRole('dialog', { name: '选择展示页' }))
  const second = dialog.getByRole('option', { name: /第 2 页.*上车/ }) as HTMLOptionElement
  fireEvent.change(dialog.getByLabelText('展示幻灯片'), { target: { value: second.value } })
  click('插入静态展示页')
  expect(within(await screen.findByLabelText('内嵌 PPT 幻灯片')).getByText('工作空间关联')).toBeInTheDocument()
  expect(prepareOfficeFiles).toHaveBeenCalledWith([tabs[1].path])
  expect(current().authoring?.officeView).toMatchObject({ format: 'pptx', slidePart: second.value })
  const first = await screen.findByRole('option', { name: /第 1 页.*集合/ }) as HTMLOptionElement
  fireEvent.change(screen.getByLabelText('展示幻灯片'), { target: { value: first.value } })
  click('更新当前视图')
  await waitFor(() => expect(current().authoring?.officeView).toMatchObject({ slidePart: first.value }))
})
