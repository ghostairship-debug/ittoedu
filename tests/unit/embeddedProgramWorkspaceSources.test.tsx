import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HTML_PROGRAM_DEFINITION, webDataSchema } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

it('follows program dependencies separately from the workbook and protects human and agent edits across source choices', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const project = createBlankCourseProjectV10()
  const book = await createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[23, 42]] }] })
  const bookVersion = resourceContentSha256(book)
  const bookLink = { path: '报名.xlsx', mode: 'live' as const, version: bookVersion }
  const workbookProgram = { assetId: 'book', sheet: '报名', input: 'A1', range: 'B1', read: ['A1'],
    values: JSON.stringify({ name: '报名', input: 'A1', cells: { A1: 23 }, columns: { B1: [42] }, minimum: 23, maximum: 23, original: 23 }) }
  project.assets.book = { id: 'book', path: 'workbooks/book.xlsx', workbookVersion: bookVersion, workspaceLink: bookLink }
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances.trial = { id: 'trial', definitionId: HTML_PROGRAM_DEFINITION.id, name: '报名试算',
    data: { html: '<p>旧稿</p>' }, authoring: { workbookProgram },
    frame: { width: 500, height: 300, transform: [1, 0, 0, 1, 42, 32] } }
  project.instances[project.rootIds[0]].childIds = ['trial']
  const host = await createV10StoreHost(project, { assets: { book }, components: {} }, false)
  await state().connectCourseDocuments(host.api)
  const kernel = state().courseKernel
  kernel.selectInstances(['trial'])

  // Only workspace I/O is simulated. The program capture goes through the production resource planner.
  const workspaceId = 'spring', commit = 'e'.repeat(40)
  const entry = '互动/试算.html', alternate = '互动/旧版.htm', dependency = '互动/app.js'
  const subscribers = new Set<(e: WorkspaceFilesChange) => void>()
  const script = (n: number) => `document.querySelector("p").textContent = ${n}`
  let value = 10, programReads = 0
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type === 'workspace-links') {
      const input = req.request
      if (input.action === 'read' && input.path === bookLink.path) return { path: input.path, bytes: book, version: bookVersion }
      if (input.action === 'sources' && input.format === 'html') return [entry, alternate]
      if (input.action === 'program') {
        programReads++
        const html = `<!doctype html><p>${input.path}</p><script type="module" src="app.js"></script>`
        const js = script(input.commit === commit ? 3 : value)
        const version = resourceContentSha256(new TextEncoder().encode(html + js))
        const source = { version, paths: [dependency], notices: [] }
        if (!input.instance || input.current === version) return source
        const prepared = await prepareWorkspaceProgram({ html, instance: input.instance, assetVersions: input.assetVersions ?? {},
          overwrite: input.overwrite, siblingFiles: new Map([['app.js', new TextEncoder().encode(js)]]) })
        return { ...source, ...prepared }
      }
    }
    if (req.type === 'workspace-versions' && req.request.action === 'list')
      return { versions: [{ name: '第一版', commit, files: [entry, alternate, dependency, bookLink.path].map(path => ({ path })) }] }
    throw new Error('Unexpected request: ' + JSON.stringify(req))
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { subscribers.add(listener); return () => subscribers.delete(listener) }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files })
  render(<WorkspaceMediaSourceProvider directory="D:/春游" files={files}>
    <XlsxCourseTables><Inspector /></XlsxCourseTables>
  </WorkspaceMediaSourceProvider>)
  const owner = () => host.model().project.instances.trial
  const data = () => webDataSchema.parse(owner().data)
  const link = () => owner().authoring?.programLink
  const saveDependency = (n: number) => act(async () => {
    value = n
    for (const emit of subscribers) emit({ workspaceId, changedPaths: [dependency] })
  })
  const click = async (name: string) => {
    const button = await screen.findByRole('button', { name })
    await waitFor(() => expect(button).toBeEnabled())
    await act(async () => { fireEvent.click(button) })
  }
  const mode = (value: string) => fireEvent.change(screen.getByLabelText('关联方式'), { target: { value } })
  const edit = (actor: 'human' | 'agent', path: string[], value: string) => act(async () => {
    const { documentId, epoch, revision } = host.first.read()
    const result = await host.api.dispatch({ documentId, epoch, baseRevision: revision, actor, operationId: 'local-' + actor,
      mutation: { type: 'command', command: captureComponentOperation(host.model().project,
        [{ type: 'data.set', instanceId: 'trial', path, value }]) } })
    expect(result.status).toBe('applied')
  })

  fireEvent.click(await screen.findByText('工作空间关联'))
  expect(await screen.findByLabelText('入口网页')).toHaveValue(entry)
  await click('采用并关联')
  await waitFor(() => expect(programReads).toBeGreaterThan(1))
  expect(link()).toMatchObject({ mode: 'live', path: entry, paths: [dependency] })
  expect(data().modules?.['app.js']).toBe(script(10))
  expect(screen.getByText(dependency)).toBeTruthy()
  act(() => kernel.selectInstances([]))
  await saveDependency(11)
  await waitFor(() => expect(data().modules?.['app.js']).toBe(script(11)))
  act(() => kernel.selectInstances(['trial']))
  fireEvent.click(await screen.findByText(/工作空间关联/))
  mode('manual')
  await click('暂停实时跟随')
  await saveDependency(12)
  expect(await screen.findByText(/来源与工程中采用的版本不同/)).toBeTruthy()
  expect(data().modules?.['app.js']).toBe(script(11))
  await click('刷新网页程序')
  expect(data().modules?.['app.js']).toBe(script(12))
  mode('live')
  await click('更换关联')

  const localHtml = data().html.replace(entry, '人工标题')
  await edit('human', ['html'], localHtml)
  await saveDependency(13)
  expect(await screen.findByText(/工程内的网页程序已单独修改/)).toBeTruthy()
  expect(data().html).toBe(localHtml)
  expect(screen.getByRole('button', { name: '刷新网页程序' })).toBeDisabled()
  fireEvent.click(screen.getByLabelText('用来源替换工程内的网页程序修改'))
  await click('刷新网页程序')
  expect(data().modules?.['app.js']).toBe(script(13))
  await edit('agent', ['modules', 'app.js'], script(81))
  await saveDependency(14)
  expect(await screen.findByText(/工程内的网页程序已单独修改/)).toBeTruthy()
  expect(data().modules?.['app.js']).toBe(script(81))

  mode('pinned')
  await screen.findByLabelText('历史版本')
  const selector = screen.getByLabelText('入口网页') as HTMLSelectElement
  expect([...selector.options].map(item => item.value)).toEqual([entry, alternate])
  fireEvent.change(selector, { target: { value: alternate } })
  fireEvent.click(screen.getByLabelText('用来源替换工程内的网页程序修改'))
  await click('更换关联')
  expect(link()).toMatchObject({ mode: 'pinned', path: alternate, commit })
  const readsWhenPinned = programReads
  await saveDependency(15)
  expect(data().html).toContain(alternate)
  expect(data().modules?.['app.js']).toBe(script(3))
  await click('解除关联')
  await saveDependency(16)
  expect(link()).toBeUndefined()
  expect(programReads).toBe(readsWhenPinned)
  expect(data().modules?.['app.js']).toBe(script(3))
  expect(owner().authoring?.workbookProgram).toEqual(workbookProgram)
  expect(host.model().project.assets.book.workspaceLink).toEqual(bookLink)
})
