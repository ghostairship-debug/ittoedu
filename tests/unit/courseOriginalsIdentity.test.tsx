import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, expect, it, vi } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planProgramAdoption } from '../../src/core/course/embeddedProgram'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { prepareEmbeddedProgramFiles } from '../../src/main/workbench/htmlImport/embeddedProgramFiles'
import { captureProgramOriginal } from '../../src/main/workbench/htmlImport/programOriginal'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { currentEmbeddedSources } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { CourseOriginalsDialog } from '../../src/renderer/documents/CourseOriginalsDialog'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import type { DocumentModel } from '../../src/shared/workbench/document'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => {
  cleanup()
  useEditorStore.getState().courseBridge.dispose()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

async function setup() {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  const exported: string[] = [], entry = 'index.html'
  vi.stubGlobal('desktopAPI', { embeddedProgram: prepareEmbeddedProgramFiles,
    async exportBinary({ bytes }: { bytes: Uint8Array }) {
      exported.push(strFromU8(unzipSync(bytes)[entry]))
      return true
    } })
  const project = createBlankCourseProjectV10(), driver = new CourseV10Driver()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances[project.rootIds[0]].childIds = ['a', 'b']
  for (const id of ['a', 'b']) project.instances[id] = { id, definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' } }
  let model: Extract<DocumentModel, { kind: 'course-v10' }> = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  for (const id of ['a', 'b']) {
    const instance = model.project.instances[id]
    const read = await readVersionProgramFiles({ paths: [entry], async read() { return new TextEncoder().encode('<p>' + id + '</p>') } }, entry)
    const prepared = await prepareWorkspaceProgram({ ...read, instance, assetVersions: {} })
    const { edits } = planProgramAdoption(model, instance, { source: { ...prepared, version: read.version,
      paths: read.paths, original: captureProgramOriginal(entry, read.entryBytes, read.siblingFiles) } })
    model = driver.apply(model, captureComponentOperation(model.project, edits)) as typeof model
  }
  const host = await createV10StoreHost(model.project, model.resources, false)
  await useEditorStore.getState().connectCourseDocuments(host.api)
  const inspect = async () => ({ projectId: project.id, revision: host.first.read().revision, internal: currentEmbeddedSources(host.model()) })
  function open(files?: WorkspaceFilesAPI) {
    const dialog = render(<WorkspaceMediaSourceProvider directory={files ? 'workspace' : null} files={files}>
      <CourseOriginalsDialog documentId={host.first.documentId} epoch={host.first.read().epoch}
        inspect={inspect} place={true} close={() => dialog.unmount()} />
    </WorkspaceMediaSourceProvider>)
  }
  return { host, open, exported }
}

it.each(['HTML', 'ZIP'])('merges a returned entry against its original %s and undoes the adoption as one edit', async format => {
  const { host, open, exported } = await setup()
  open()
  const row = (await screen.findByText('网页程序（1）')).closest('details')!
  fireEvent.click(row.querySelector('summary')!)
  fireEvent.click(within(row).getByText('合回独立网页改动'))
  for (const [label, html] of [['取出时的 HTML', '<p>a</p>'], ['外部改后的 HTML', '<p>新版</p>']]) {
    const zip = format === 'ZIP' && label.startsWith('取出')
    const data = zip ? zipSync({ 'dist/index.html': strToU8('<p>别的页面</p>'), 'index.html': strToU8(html) }) : strToU8(html)
    const file = new File([], zip ? '网页原稿.ZIP' : 'index.html')
    Object.assign(file, { arrayBuffer: async () => data.buffer })
    if (zip) expect(within(row).getByLabelText(label).getAttribute('accept')).toContain('.zip')
    fireEvent.change(within(row).getByLabelText(label), { target: { files: [file] } })
  }
  fireEvent.submit(within(row).getByText('对比改动').closest('form')!)
  fireEvent.click(await screen.findByText('应用到工程并重载网页'))
  await screen.findByText(/已合回网页改动/)
  expect(host.model().project.instances.a.data).toMatchObject({ html: '<p>新版</p>' })
  expect(host.model().project.instances.b.data).toMatchObject({ html: '<p>b</p>' })
  fireEvent.click(within(row).getByText('取出采用时源码'))
  await waitFor(() => expect(exported).toEqual(['<p>新版</p>']))
  await act(async () => { await useEditorStore.getState().courseBridge.undo() })
  expect(host.model().project.instances.a.data).toMatchObject({ html: '<p>a</p>' })
})

it('compares just the returned HTML in a fresh profile and leaves the choice to the author', async () => {
  const { host, open } = await setup()
  open()
  const row = (await screen.findByText('网页程序（1）')).closest('details')!
  fireEvent.click(row.querySelector('summary')!)
  fireEvent.click(within(row).getByText('合回独立网页改动'))
  const file = new File([], 'index.html')
  Object.assign(file, { arrayBuffer: async () => strToU8('<p>回件</p>').buffer })
  fireEvent.change(within(row).getByLabelText('外部改后的 HTML'), { target: { files: [file] } })
  fireEvent.submit(within(row).getByText('对比改动').closest('form')!)
  const remote = await within(row).findByRole('button', { name: /采用外部/ })
  expect(within(row).queryByText('应用到工程并重载网页')).toBeNull()
  fireEvent.click(within(row).getByRole('button', { name: /保留工程/ }))
  expect(within(row).queryByText('应用到工程并重载网页')).toBeNull()
  fireEvent.click(remote)
  expect(host.first.read().undoDepth).toBe(0)
  fireEvent.click(within(row).getByText('应用到工程并重载网页'))
  await screen.findByText(/已合回网页改动/)
  expect(host.model().project.instances.a.data).toMatchObject({ html: '<p>回件</p>' })
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await useEditorStore.getState().courseBridge.undo() })
  expect(host.model().project.instances.a.data).toMatchObject({ html: '<p>a</p>' })
})

it('imports a selected snapshot into both displays without linking or changing an independent copy', async () => {
  const { host, open } = await setup()
  open()
  const summary = await screen.findByText('网页程序（1）')
  fireEvent.click(summary)
  fireEvent.click(within(summary.closest('details')!).getByText('共享展示到当前页'))
  await waitFor(() => expect(host.model().project.instances.a.authoring?.programView).toBeDefined())
  const path = '移动后/index.html'
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'root') return { workspaceId: 'workspace' }
    if (input.type !== 'workspace-links') throw new Error(input.type)
    const { request } = input
    if (request.action === 'sources') return ['同名/index.html', path]
    if (request.action !== 'program' || request.path !== path || !request.instance) throw new Error(request.action)
    const source = { [path]: '<p>新版</p><script src="lib/add.js"></script>', '移动后/lib/add.js': 'let n=11;' }
    const read = await readVersionProgramFiles({ paths: Object.keys(source),
      async read(name) { return new TextEncoder().encode(source[name as keyof typeof source]) } }, path)
    const prepared = await prepareWorkspaceProgram({ ...read, instance: request.instance, assetVersions: request.assetVersions ?? {} })
    return { ...prepared, version: read.version, paths: read.paths, original: captureProgramOriginal(path, read.entryBytes, read.siblingFiles) }
  }) as WorkspaceFilesAPI
  open(files)
  const row = (await screen.findByText(/2 个视图共享/)).closest('details')!
  fireEvent.click(row.querySelector('summary')!)
  fireEvent.click(within(row).getByText('从工作空间更新共享源码'))
  const select = await screen.findByLabelText('共享源码入口')
  const apply = screen.getByText('更新 2 处共享展示')
  expect(apply).toBeDisabled()
  fireEvent.change(select, { target: { value: path } })
  fireEvent.click(apply)
  await screen.findByText(/已从「移动后\/index.html」更新共享源码/)
  const views = currentEmbeddedSources(host.model()).find(item => item.views.length === 2)!.views
  for (const { instanceId } of views) {
    const instance = host.model().project.instances[instanceId]
    expect(instance.data).toMatchObject({ html: '<p>新版</p><script>let n=11;</script>' })
    expect(instance.authoring?.programLink).toBeUndefined()
  }
  expect(host.model().project.instances.b.data).toMatchObject({ html: '<p>b</p>' })
  await act(async () => { await useEditorStore.getState().courseBridge.undo() })
  for (const { instanceId } of views) expect(host.model().project.instances[instanceId].data).toMatchObject({ html: '<p>a</p>' })
})

it('locates the second same-name program, marks the canvas selection and edits and extracts only that original', async () => {
  const { open, exported } = await setup()
  open()
  const second = async () => (await screen.findByText('网页程序（2）')).closest('details')!
  fireEvent.click((await second()).querySelector('summary')!)
  fireEvent.click(screen.getByRole('button', { name: /定位 网页程序（2）/ }))
  await waitFor(() => expect(useEditorStore.getState().courseView.selectedInstanceIds).toEqual(['b']))
  open()
  const row = await second()
  expect(row.querySelector('summary')).toHaveTextContent('画布已选')
  const first = screen.getByText('网页程序（1）').closest('details')!
  expect(first.querySelector('summary')).not.toHaveTextContent('画布已选')
  fireEvent.click(row.querySelector('summary')!)
  fireEvent.click(within(row).getByText('编辑内嵌源码'))
  const editor = EditorView.findFromDOM(await screen.findByRole('textbox', { name: '纯文本编辑' }))!
  expect(editor.state.doc.toString()).toEqual('<p>b</p>')
  act(() => editor.dispatch({ changes: { from: 3, to: 4, insert: '改' } }))
  fireEvent.click(screen.getByText('应用到工程'))
  await screen.findByText(/已更新工程内的网页和源码/)
  fireEvent.click(within(row).getByText('取出采用时源码'))
  await waitFor(() => expect(exported).toEqual(['<p>改</p>']))
  fireEvent.click(first.querySelector('summary')!)
  fireEvent.click(within(first).getByText('取出采用时源码'))
  await waitFor(() => expect(exported).toEqual(['<p>改</p>', '<p>a</p>']))
})

it('places a shared display, updates both from the dialog and undoes the source revision together', async () => {
  const { host, open, exported } = await setup()
  open()
  const summary = await screen.findByText('网页程序（1）')
  fireEvent.click(summary)
  fireEvent.click(within(summary.closest('details')!).getByText('共享展示到当前页'))
  await waitFor(() => expect(host.model().project.instances.a.authoring?.programView).toBeDefined())
  open()
  const row = (await screen.findByText(/2 个视图共享/)).closest('details')!
  const ids = currentEmbeddedSources(host.model()).find(item => item.views.length === 2)!.views.map(item => item.instanceId)
  const values = () => ids.map(id => (host.model().project.instances[id].data as { html: string }).html)
  fireEvent.click(row.querySelector('summary')!)
  fireEvent.click(within(row).getByText('编辑共享源码'))
  const editor = EditorView.findFromDOM(await screen.findByRole('textbox', { name: '纯文本编辑' }))!
  act(() => editor.dispatch({ changes: { from: 3, to: 4, insert: '共用' } }))
  fireEvent.click(screen.getByText('应用到工程'))
  await screen.findByText(/已更新工程内的网页和源码/)
  expect(values()).toEqual(['<p>共用</p>', '<p>共用</p>'])
  expect(host.model().project.instances.b.data).toMatchObject({ html: '<p>b</p>' })
  fireEvent.click(within(row).getByText('取出采用时源码'))
  await waitFor(() => expect(exported).toEqual(['<p>共用</p>']))
  await act(async () => { await useEditorStore.getState().courseBridge.undo() })
  expect(values()).toEqual(['<p>a</p>', '<p>a</p>'])
  await act(async () => { await useEditorStore.getState().courseBridge.redo() })
  expect(values()).toEqual(['<p>共用</p>', '<p>共用</p>'])
})
