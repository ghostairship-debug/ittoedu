import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { editEmbeddedOffice, insertEmbeddedOffice, readEmbeddedOffice } from '../../src/renderer/composition/embeddedOffice'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { useCourseTableSources, XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('shares the GLX source controls across Word and PPT, including protected edits and version-specific view confirmation', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  const kernel = state().courseKernel
  const word = async (text: string) => (await applyOfficeContent(undefined,
    { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text }, { type: 'paragraph', text: '年级组' }] })).bytes
  const deck = async (title: string) => (await applyOfficeContent(undefined,
    { format: 'pptx', operation: 'create', slides: [{ title }] })).bytes
  const [initialWord, nextWord, initialDeck, nextDeck, finalDeck] = await Promise.all([
    word('初稿通知'), word('更新后的通知'), deck('周一出发'), deck('周二出发'), deck('周三出发'),
  ])
  const workspaceId = 'trip', commit = 'f'.repeat(40)
  const paths = { docx: '资料/活动.docx', pptx: '资料/行程.pptx', xlsx: '资料/报名.xlsx',
    'design.json': '资料/海报.design.json', html: '资料/程序.html', image: '资料/封面.png' }
  const saved = new Map([[paths.docx, initialWord], [paths.pptx, nextDeck]])
  const subscribers = new Set<(e: WorkspaceFilesChange) => void>()
  const findBase = vi.fn<() => Uint8Array | null>(() => null)
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type === 'workspace-links' && req.request.action === 'sources')
      return req.request.format === 'docx' ? [...saved.keys()].filter(path => path.endsWith('.docx')) : [paths[req.request.format]]
    if (req.type === 'workspace-links' && req.request.action === 'read') {
      const { path } = req.request, bytes = saved.get(path)!
      return { path, name: path.split('/').pop()!, bytes, version: resourceContentSha256(bytes) }
    }
    if (req.type === 'workspace-versions' && req.request.action === 'office-base') {
      expect(req.request).toMatchObject({ path: moved, version: resourceContentSha256(nextWord) })
      return findBase()
    }
    if (req.type === 'workspace-versions' && req.request.action === 'list')
      return { versions: [{ name: '历史整件', commit, files: Object.values(paths).map(path => ({ path })) }] }
    if (req.type === 'workspace-versions' && req.request.action === 'read' && req.request.path === paths.pptx)
      return { path: paths.pptx, bytes: finalDeck }
    throw new Error('Unexpected request: ' + JSON.stringify(req))
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { subscribers.add(listener); return () => subscribers.delete(listener) }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedOffice: projectEmbeddedOffice })
  const ppt = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'pptx', bytes: initialDeck })
  const doc = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'docx', bytes: initialWord })
  const asset = (id: string) => host.model().project.assets[host.model().project.instances[id].authoring!.officeView!.assetId]
  let beginEditing!: () => () => void
  function Inspector() {
    const { enterEditor } = useCourseTableSources()!.workbooks
    beginEditing = () => enterEditor(host.first.documentId, host.first.read().epoch, asset(doc).id)
    return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
  }
  const mount = () => render(<WorkspaceMediaSourceProvider directory="D:/春游" files={files}>
    <XlsxCourseTables><Inspector /></XlsxCourseTables>
  </WorkspaceMediaSourceProvider>)
  const session = mount()
  const click = async (name: string) => {
    const button = await screen.findByRole('button', { name })
    await waitFor(() => expect(button).toBeEnabled())
    await act(async () => { fireEvent.click(button) })
  }
  fireEvent.click(await screen.findByText('工作空间关联'))
  expect(await screen.findByLabelText('来源 Word 文档')).toHaveValue(paths.docx)
  await click('采用并关联')
  expect(asset(doc).workspaceLink).toMatchObject({ path: paths.docx, mode: 'live' })
  const endEditing = beginEditing()
  saved.set(paths.docx, nextWord)
  await act(async () => { for (const emit of subscribers) emit({ workspaceId, changedPaths: [paths.docx] }) })
  expect(await screen.findByText(/完成编辑后再检查/)).toBeTruthy()
  expect(asset(doc).officeVersion).toBe(resourceContentSha256(initialWord))
  await act(async () => { kernel.selectInstances([ppt]); endEditing() })
  await waitFor(() => expect(asset(doc).officeVersion).toBe(resourceContentSha256(nextWord)))

  // A directory rename followed by another file move is explicit evidence.
  // Reusing the old filename must not silently replace the adopted document.
  const moved = '资料移交/通知.docx'
  saved.set(moved, nextWord)
  saved.set(paths.docx, initialWord)
  await act(async () => {
    for (const emit of subscribers) {
      emit({ workspaceId, changedPaths: ['资料'], relocations: [{ from: '资料', to: '新目录' }] })
      emit({ workspaceId, changedPaths: ['新目录'], relocations: [{ from: '新目录/活动.docx', to: moved }] })
      emit({ workspaceId, changedPaths: [paths.docx] })
    }
    kernel.selectInstances([doc])
  })
  fireEvent.click(await screen.findByText(/工作空间关联/))
  expect(await screen.findByText(/资料移交\/通知.docx.*确认/)).toBeTruthy()
  await click('只更新来源位置')
  expect(asset(doc).workspaceLink).toMatchObject({ path: moved, mode: 'live', version: resourceContentSha256(nextWord) })
  expect(asset(doc).officeVersion).toBe(resourceContentSha256(nextWord))
  fireEvent.change(screen.getByLabelText('关联方式'), { target: { value: 'manual' } })
  await click('暂停实时跟随')
  const edit = async (index: number, text: string) => {
    await act(async () => {
      await editEmbeddedOffice(kernel, doc, (await readEmbeddedOffice(kernel, doc)).binding,
        { format: 'docx', edits: [{ type: 'paragraph', index, text }] })
    })
  }
  const external = async (bytes: Uint8Array, text: string) => (await applyOfficeContent(bytes, {
    format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text }],
  })).bytes
  await edit(1, '六年级组 陈老师')
  const east = await external(nextWord, '东门集合')
  saved.set(moved, east)
  // A fresh workspace owner no longer has the in-session ancestor.
  session.unmount()
  mount()
  fireEvent.click(await screen.findByText(/工作空间关联/))
  expect(findBase).not.toHaveBeenCalled()
  await click('刷新文档')
  expect(await screen.findByText(/工程内的文档已单独修改/)).toBeTruthy()
  expect((await readEmbeddedOffice(kernel, doc)).inspection).toMatchObject({
    paragraphs: [{ text: '更新后的通知' }, { text: '六年级组 陈老师' }],
  })
  findBase.mockReturnValue(nextWord)
  await click('刷新文档')
  expect(asset(doc).workspaceLink?.version).toBe(resourceContentSha256(east))
  expect((await readEmbeddedOffice(kernel, doc)).inspection).toMatchObject({
    paragraphs: [{ text: '东门集合' }, { text: '六年级组 陈老师' }],
  })
  // Undo restores the previous link version but not its bytes in the
  // embedded copy, which still has the local edit. Refresh, without redo.
  await act(async () => { await state().courseBridge.undo() })
  expect(asset(doc).workspaceLink?.version).toBe(resourceContentSha256(nextWord))
  await click('刷新文档')
  expect(asset(doc).workspaceLink?.version).toBe(resourceContentSha256(east))
  expect((await readEmbeddedOffice(kernel, doc)).inspection).toMatchObject({
    paragraphs: [{ text: '东门集合' }, { text: '六年级组 陈老师' }],
  })
  const merged = asset(doc).officeVersion
  await click('刷新文档')
  expect(asset(doc).officeVersion).toBe(merged)
  await edit(0, '南门集合')
  saved.set(moved, await external(east, '北门集合'))
  await click('刷新文档')
  expect(await screen.findByText(/Word 修改冲突/)).toBeTruthy()
  expect(findBase).toHaveBeenCalledTimes(2)
  expect((await readEmbeddedOffice(kernel, doc)).inspection).toMatchObject({
    paragraphs: [{ text: '南门集合' }, { text: '六年级组 陈老师' }],
  })
  await act(async () => { kernel.selectInstances([ppt]) })

  fireEvent.click(await screen.findByText('工作空间关联'))
  expect(await screen.findByLabelText('来源 PPT 演示文稿')).toHaveValue(paths.pptx)
  await click('采用并关联')
  expect(asset(ppt).workspaceLink).toBeUndefined()
  expect(await screen.findByText(/周二出发/)).toBeTruthy()
  const heading = inspectOfficeFields(finalDeck).paragraphs[0]
  const tagged = applyOfficeFields(finalDeck, { type: 'bind', paragraphId: heading.id, start: 0,
    text: '周三', value: '周三', source: { path: '报名.xlsx', mode: 'live', sheet: '原表', cell: 'F1' } })
  saved.set(paths.pptx, tagged.bytes)
  await click('按原页码更新')
  expect(asset(ppt).workspaceLink).toBeUndefined()
  expect(await screen.findByText(/周三出发/)).toBeTruthy()
  await click('按原页码更新')
  expect(asset(ppt).workspaceLink).toMatchObject({ path: paths.pptx, mode: 'live' })
  // A live save removed the link but retained the same visible title.
  saved.set(paths.pptx, finalDeck)
  await act(async () => { for (const emit of subscribers) emit({ workspaceId, changedPaths: [paths.pptx] }) })
  await waitFor(() => expect(asset(ppt).officeVersion).toBe(resourceContentSha256(finalDeck)))
  expect(state().statusMessage).toContain(paths.pptx + ' 已更新到工程，可撤销。')
  expect(state().statusMessage?.match(/未恢复与 报名\.xlsx · 原表!F1/g)).toHaveLength(1)
  fireEvent.change(screen.getByLabelText('关联方式'), { target: { value: 'pinned' } })
  await screen.findByLabelText('历史版本')
  expect((screen.getByLabelText('来源 PPT 演示文稿') as HTMLSelectElement).options).toHaveLength(1)
  await click('更换关联')
  expect(asset(ppt).workspaceLink).toMatchObject({ mode: 'pinned', commit })
  await click('解除关联')
  expect(asset(ppt).workspaceLink).toBeUndefined()
  expect(asset(ppt).officeVersion).toBe(resourceContentSha256(finalDeck))
})
