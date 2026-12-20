import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { currentEmbeddedSources } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { insertEmbeddedOffice, readEmbeddedOffice } from '../../src/renderer/composition/embeddedOffice'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import * as preview from '../../src/renderer/composition/officePreview'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { CourseOriginalsDialog } from '../../src/renderer/documents/CourseOriginalsDialog'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => {
  cleanup()
  useEditorStore.getState().courseBridge.dispose()
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

async function notice(text: string) {
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text }] })
  return projectEmbeddedOffice({ id: 'word', format: 'docx', bytes, fieldEdit: {
    type: 'bind', id: 'count', start: text.indexOf('20'), text: '20', value: '20', paragraphId: 'p0',
  } })
}

it('edits a workbook behind a program root, including undo, redo and saving the focused cell with no table placement', async ({ onTestFinished }) => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView') })
  }
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: projectEmbeddedWorkbook })
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject('夜游')
  const id = project.rootIds[0], sheet = '场次'
  const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [['场次', '名额'], ['夜场', 18]] }] })
  project.assets.book = { id: 'book', path: 'workbooks/book.xlsx', filename: '报名.xlsx', workbookVersion: resourceContentSha256(bytes) }
  project.assets.unused = { ...project.assets.book, id: 'unused', path: 'workbooks/unused.xlsx', filename: '旧表.xlsx' }
  const html = '<main>人工标题</main><script>document.querySelector("main").append(workbook.sheet("场次").cell("B2"))</script>'
  project.instances[id].data = { html }
  project.instances[id].authoring = { workbookProgram: {
    assetId: 'book', sheet, read: ['B2'], values: JSON.stringify({ name: sheet, cells: { B2: 18 } }),
  } }
  const host = await createV10StoreHost(project, { assets: { book: bytes, unused: bytes }, components: {} }, false)
  await useEditorStore.getState().connectCourseDocuments(host.api)
  const inspect = async () => ({ projectId: project.id, revision: host.first.read().revision, internal: currentEmbeddedSources(host.model()) })
  const value = () => JSON.parse(host.model().project.instances[id].authoring!.workbookProgram!.values).cells.B2
  render(<XlsxCourseTables><CourseOriginalsDialog documentId={host.first.documentId} epoch={host.first.read().epoch}
    inspect={inspect} place={false} close={vi.fn()} /></XlsxCourseTables>)
  fireEvent.click(await screen.findByRole('button', { name: '编辑工作簿' }))
  const input = await screen.findByLabelText('单元格内容或公式', {}, { timeout: 5000 })
  expect(input).toHaveValue('18')
  fireEvent.change(input, { target: { value: '23' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(value()).toBe(23))
  expect(host.first.read().undoDepth).toBe(1)
  fireEvent.keyDown(input, { key: 'z', ctrlKey: true })
  await waitFor(() => expect(input).toHaveValue('18'))
  expect(value()).toBe(18)
  fireEvent.keyDown(input, { key: 'y', ctrlKey: true })
  await waitFor(() => expect(input).toHaveValue('23'))
  fireEvent.change(input, { target: { value: '27' } })
  fireEvent.keyDown(input, { key: 's', ctrlKey: true })
  await waitFor(() => expect(host.disk.has('saved.glx')).toBe(true))
  const saved = host.driver.load(host.disk.get('saved.glx')!)
  if (saved.kind !== 'course-v10') throw new Error('Expected GLX')
  expect(Object.keys(saved.project.instances)).toEqual([id])
  const root = saved.project.instances[id]
  expect(root.data).toMatchObject({ html })
  expect(JSON.parse(root.authoring!.workbookProgram!.values).cells.B2).toBe(27)
  const original = await projectEmbeddedWorkbook({ id: 'book', bytes: saved.resources.assets.book })
  expect(original.snapshot.inspection.sheets[0].cells).toContainEqual(expect.objectContaining({ cell: 'B2', value: 27 }))
  fireEvent.click(screen.getByRole('button', { name: '完成编辑' }))
  await waitFor(() => expect(screen.queryByTestId('embedded-workbook')).toBeNull())
  expect(await screen.findByRole('button', { name: '编辑工作簿' })).toBeEnabled()
}, 15000)

async function openWordOriginal() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const create = wordKernel.createWordEditor
  let word!: ReturnType<typeof create>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => {
    word = create(...args)
    word.view.setProps({ handleScrollToSelection: () => true })
    return word
  })
  fireEvent.click(await screen.findByRole('button', { name: '编辑 Word 文档' }))
  await waitFor(() => expect(word?.view).toBeDefined(), { timeout: 5000 })
  return async (text: string) => {
    act(() => { word.view.dispatch(word.view.state.tr.insertText(text)) })
    fireEvent.click(screen.getByRole('button', { name: '完成编辑' }))
    await waitFor(() => expect(screen.queryByTestId('embedded-docx')).toBeNull())
  }
}

it('edits a hidden Word original in one history entry without revealing it or bypassing a lock', async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  vi.stubGlobal('desktopAPI', { embeddedOffice: projectEmbeddedOffice })
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await useEditorStore.getState().connectCourseDocuments(host.api)
  const { courseKernel: kernel, courseBridge } = useEditorStore.getState()
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '家长通知' }] })
  const id = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'docx', name: '通知.docx', bytes })
  await courseBridge.edit([{ type: 'instance.patch', instanceId: id, patch: { visible: false, locked: true } }])
  const inspect = async () => ({ projectId: host.model().project.id, revision: host.first.read().revision, internal: currentEmbeddedSources(host.model()) })
  render(<XlsxCourseTables><CourseOriginalsDialog documentId={host.first.documentId} epoch={host.first.read().epoch}
    inspect={inspect} place close={vi.fn()} /></XlsxCourseTables>)
  const open = () => screen.findByRole('button', { name: '编辑 Word 文档' })
  fireEvent.click(await open())
  expect(await screen.findByText(/使用这份原件且已锁定/)).toBeVisible()
  expect(screen.queryByTestId('embedded-docx')).toBeNull()
  await act(async () => { await courseBridge.edit([{ type: 'instance.patch', instanceId: id, patch: { locked: false } }]) })
  fireEvent.click(screen.getByRole('button', { name: '刷新原件列表' }))
  await waitFor(async () => expect(await open()).toBeEnabled())
  const before = host.first.read().undoDepth
  const insert = await openWordOriginal()
  expect(host.model().project.instances[id].visible).toBe(false)
  await insert('周六')
  const text = async () => {
    const { inspection } = await readEmbeddedOffice(kernel, id)
    return inspection.format === 'docx' && inspection.paragraphs[0].text
  }
  expect(await text()).toBe('周六家长通知')
  expect(host.first.read().undoDepth).toBe(before + 1)
  expect(host.model().project.instances[id].visible).toBe(false)
  await act(async () => { await courseBridge.undo(host.first.documentId) })
  expect(await text()).toBe('家长通知')
  expect(host.model().project.instances[id].visible).toBe(false)
}, 15000)

it('manages unplaced workbook and Word sources in the originals dialog without exposing an orphan to edits', async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  const workbook = (n: number) => applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: '登记', rows: [[n]] }] })
  const text = '报名 20 人'
  const [book, next, changed, historic, word, updated, slide] = await Promise.all([
    workbook(20), workbook(21), workbook(24), workbook(18), notice(text), notice('本期 20 人'),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: text }] }),
  ])
  const deck = await projectEmbeddedOffice({ id: 'deck', format: 'pptx', bytes: slide.bytes })
  const ppt = await projectEmbeddedOffice({ id: 'deck', format: 'pptx', bytes: slide.bytes, fieldEdit: {
    type: 'bind', id: 'summary', paragraphId: deck.fieldInfo!.paragraphs.find(p => p.text === text)!.id, start: 0, text, value: text,
  } })
  const project = createBlankCourseProjectV10()
  project.assets.book = { id: 'book', path: 'workbooks/book.xlsx', filename: '报名.xlsx', workbookVersion: resourceContentSha256(book.bytes) }
  project.assets.unused = { ...project.assets.book, id: 'unused', path: 'workbooks/unused.xlsx', filename: '孤稿.xlsx' }
  project.assets.word = { id: 'word', path: 'office/word.docx', filename: '通知.docx', officeVersion: word.binding.fileVersion,
    officeCells: { count: { assetId: 'book', sheet: '登记', cell: 'A1' } } }
  project.assets.deck = { id: 'deck', path: 'office/deck.pptx', filename: '本期.pptx', officeVersion: ppt.binding.fileVersion,
    officeCells: { summary: { assetId: 'word', target: { kind: 'field', id: 'count' } } } }
  const h = await createV10StoreHost(project, { assets: { book: book.bytes, unused: book.bytes, word: word.bytes,
    deck: ppt.bytes }, components: {} }, false)
  await useEditorStore.getState().connectCourseDocuments(h.api)
  const { courseKernel: kernel } = useEditorStore.getState()
  const workspaceId = 'trip', commit = 'd'.repeat(40)
  const saved = new Map([['报名.xlsx', next.bytes], ['调整.xlsx', book.bytes], ['通知.docx', updated.bytes]])
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type === 'workspace-links' && req.request.action === 'sources') {
      const suffix = '.' + req.request.format
      return [...saved.keys()].filter(path => path.endsWith(suffix))
    }
    if (req.type === 'workspace-links' && req.request.action === 'read') {
      const { path } = req.request, bytes = saved.get(path)
      if (!bytes) throw new Error('来源不存在。')
      return { path, bytes, name: path, version: resourceContentSha256(bytes) }
    }
    if (req.type === 'workspace-versions' && req.request.action === 'list')
      return { versions: [{ name: '初稿', commit, files: [{ path: '调整.xlsx' }] }] }
    if (req.type === 'workspace-versions' && req.request.action === 'read' && req.request.commit === commit)
      return { path: req.request.path, bytes: historic.bytes }
    throw new Error('Unexpected request: ' + JSON.stringify(req))
  }) as WorkspaceFilesAPI
  files.subscribe = () => () => {}
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedWorkbook: projectEmbeddedWorkbook, embeddedOffice: projectEmbeddedOffice })
  vi.spyOn(preview, 'buildEmbeddedOfficeHtml').mockImplementation(async ({ inspection }) => {
    if (inspection.format !== 'pptx') throw new Error('仅有 PPT 视图。')
    return inspection.slides[0].shapes.map(shape => shape.text).join('')
  })
  const view = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'pptx', assetId: 'deck' })
  const inspect = async () => ({ projectId: project.id, revision: h.first.read().revision, internal: currentEmbeddedSources(h.model()) })
  const display = () => (h.model().project.instances[view].data as { html: string }).html
  render(<WorkspaceMediaSourceProvider directory="D:/春游" files={files}>
    <XlsxCourseTables><CourseOriginalsDialog documentId={h.first.documentId} epoch={h.first.read().epoch}
      inspect={inspect} place close={vi.fn()} /></XlsxCourseTables>
  </WorkspaceMediaSourceProvider>)
  const document = within(await screen.findByRole('group', { name: '通知.docx的来源' }))
  const excel = within(screen.getByRole('group', { name: '报名.xlsx的来源' }))
  expect(screen.queryByRole('group', { name: '孤稿.xlsx的来源' })).toBeNull()
  const click = async (region: typeof excel, name: string) => {
    const button = await region.findByRole('button', { name })
    await waitFor(() => expect(button).toBeEnabled())
    await act(async () => { fireEvent.click(button) })
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新原件列表' })).toBeEnabled())
  }
  fireEvent.click(document.getByText('工作空间关联'))
  await click(document, '采用并关联')
  expect(display()).toBe('本期 20 人')
  fireEvent.click(excel.getByText('工作空间关联'))
  await click(excel, '采用并关联')
  expect(display()).toBe('本期 21 人')
  expect(document.getByText(/工程内已单独修改/)).toBeVisible()
  // Same-source Word refresh can merge changes, but an unchanged external
  // document must not roll back the newer reading supplied by the workbook.
  const linkedVersion = h.model().project.assets.word.officeVersion
  const depth = h.first.read().undoDepth
  await click(document, '刷新文档')
  expect(display()).toBe('本期 21 人')
  expect(h.model().project.assets.word.officeVersion).toBe(linkedVersion)
  expect(h.first.read().undoDepth).toBe(depth)
  fireEvent.change(excel.getByLabelText('关联方式'), { target: { value: 'manual' } })
  await click(excel, '暂停实时跟随')
  expect(h.model().project.assets.book.workspaceLink?.mode).toBe('manual')
  saved.set('报名.xlsx', changed.bytes)
  await click(excel, '刷新工作簿')
  expect(display()).toBe('本期 24 人')
  saved.delete('报名.xlsx')
  await click(excel, '刷新来源列表')
  expect(await excel.findByText(/来源不可用，工程内的工作簿已保留/)).toBeVisible()
  fireEvent.change(excel.getByLabelText('来源工作簿'), { target: { value: '调整.xlsx' } })
  await click(excel, '更换关联')
  expect(display()).toBe('本期 20 人')
  fireEvent.change(excel.getByLabelText('关联方式'), { target: { value: 'pinned' } })
  await excel.findByLabelText('历史版本')
  await click(excel, '更换关联')
  expect(h.model().project.assets.book.workspaceLink).toMatchObject({ mode: 'pinned', commit })
  expect(display()).toBe('本期 18 人')
  await click(excel, '解除关联')
  await click(document, '解除关联')
  expect(h.model().project.assets.word.workspaceLink).toBeUndefined()
  expect(h.model().project.assets.book.workspaceLink).toBeUndefined()
  expect(display()).toBe('本期 18 人')
  expect(Object.keys(h.model().project.instances)).toHaveLength(2)
  expect(screen.queryByText(/当前稿已变化/)).toBeNull()
  const before = h.first.read().undoDepth
  const insert = await openWordOriginal()
  await insert('周六')
  expect(display()).toBe('周六本期 18 人')
  expect(Object.keys(h.model().project.instances)).toHaveLength(2)
  expect(h.first.read().undoDepth).toBe(before + 1)
}, 20000)
