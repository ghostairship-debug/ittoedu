import { act, cleanup, render, waitFor } from '@testing-library/react'
import ExcelJS from 'exceljs'
import { afterEach, expect, it, vi } from 'vitest'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { localProgramVersion } from '../../src/core/course/embeddedProgram'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import * as preview from '../../src/renderer/composition/officePreview'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { resourceContentSha256 as version } from '../../src/shared/resourceContent'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost, deferred } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function follow(project: ReturnType<typeof createBlankCourseProjectV10>, assets: Record<string, Uint8Array>,
  saved: Record<string, Uint8Array>, programReady?: Promise<void>) {
  const host = await createV10StoreHost(project, { assets, components: {} }, false)
  await state().connectCourseDocuments(host.api)
  const workspaceId = 'trip', reads = new Set<string>()
  let send!: (event: WorkspaceFilesChange) => void
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type === 'workspace-links' && (req.request.action === 'read' || req.request.action === 'program')) {
      const { path } = req.request, bytes = saved[path]
      reads.add(path)
      if (req.request.action === 'read') return { path, name: path, bytes, version: version(bytes) }
      const source = { version: version(bytes), paths: [], notices: [] }
      if (!req.request.instance) return source
      await programReady
      return { ...source, ...await prepareWorkspaceProgram({ html: new TextDecoder().decode(bytes), instance: req.request.instance,
        assetVersions: {}, siblingFiles: new Map() }) }
    }
    throw new Error(req.type)
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { send = listener; return () => {} }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedWorkbook: projectEmbeddedWorkbook, embeddedOffice: projectEmbeddedOffice })
  render(<WorkspaceMediaSourceProvider directory="D:/春游" files={files}><XlsxCourseTables><span /></XlsxCourseTables></WorkspaceMediaSourceProvider>)
  await waitFor(() => expect(reads.size).toBe(Object.keys(saved).length))
  const notify = () => act(async () => send({ workspaceId, changedPaths: Object.keys(saved) }))
  return { host, notify }
}

it('applies two separately saved workbooks to different fields of one Word paragraph', async () => {
  const title = '甲 20，乙 30'
  const sheet = (n: number) => applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[n]] }] })
  const [a, b, a2, b2, doc] = await Promise.all([sheet(20), sheet(30), sheet(23), sheet(34),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: title }] })])
  const bind = (bytes: Uint8Array, id: string, text: string) => projectEmbeddedOffice({ id: 'word', format: 'docx', bytes,
    fieldEdit: { type: 'bind', id, paragraphId: 'p0', start: title.indexOf(text), text, value: text } })
  const word = await bind((await bind(doc.bytes, 'a', '20')).bytes, 'b', '30')
  const project = createBlankCourseProjectV10()
  const assets = { a: a.bytes, b: b.bytes, word: word.bytes }
  for (const id of ['a', 'b'] as const) project.assets[id] = { id, path: id + '.xlsx', workbookVersion: version(assets[id]),
    workspaceLink: { mode: 'live', path: id + '.xlsx', version: version(assets[id]) } }
  project.assets.word = { id: 'word', path: 'office/notice.docx', officeVersion: word.binding.fileVersion,
    officeCells: { a: { assetId: 'a', sheet: '报名', cell: 'A1' }, b: { assetId: 'b', sheet: '报名', cell: 'A1' } } }
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.instances.view = { id: 'view', definitionId: WEB_DEFINITION.id, data: { html: title },
    authoring: { officeView: { format: 'docx', assetId: 'word' } } }
  project.instances[project.rootIds[0]].childIds = ['view']
  vi.spyOn(preview, 'buildEmbeddedOfficeHtml').mockImplementation(async ({ inspection }) =>
    inspection.format === 'docx' ? inspection.paragraphs[0].text : '')
  const saved = { 'a.xlsx': a.bytes, 'b.xlsx': b.bytes }
  const { host, notify } = await follow(project, assets, saved)
  saved['a.xlsx'] = a2.bytes
  saved['b.xlsx'] = b2.bytes
  await notify()
  await waitFor(() => expect(host.model().project.instances.view.data, state().statusMessage ?? '').toMatchObject({ html: '甲 23，乙 34' }))
  expect(inspectOfficeContent(host.model().resources.assets.word, 'docx')).toMatchObject({ paragraphs: [{ text: '甲 23，乙 34' }] })
})

it('keeps an HTML refresh that finishes after the workbook changed on that same instance', async () => {
  async function sheet(n: number) {
    const book = new ExcelJS.Workbook(), page = book.addWorksheet('报名')
    page.addRow([n, { formula: 'A1*2', result: n * 2 }])
    page.getCell('A1').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 3] }
    return new Uint8Array(await book.xlsx.writeBuffer())
  }
  const [book, next] = await Promise.all([sheet(1), sheet(2)])
  const project = createBlankCourseProjectV10(), encode = (html: string) => new TextEncoder().encode(html)
  const saved = { '报名.xlsx': book, '试算.html': encode('<p>旧稿</p>') }
  project.assets.book = { id: 'book', path: 'book.xlsx', workbookVersion: version(book),
    workspaceLink: { path: '报名.xlsx', mode: 'live', version: version(book) } }
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  const page = { id: 'trial', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '<p>旧稿</p>' } }
  project.instances.trial = { ...page, authoring: {
    workbookProgram: { assetId: 'book', sheet: '报名', input: 'A1', range: 'B1:B1', read: ['A1'], values: '{}' },
    programLink: { path: '试算.html', mode: 'live', paths: [], version: version(saved['试算.html']), adopted: localProgramVersion(page, {}) },
  } }
  project.instances[project.rootIds[0]].childIds = ['trial']
  const ready = deferred()
  const { host, notify } = await follow(project, { book }, saved, ready.promise)
  saved['报名.xlsx'] = next
  saved['试算.html'] = encode('<p>新稿</p>')
  await notify()
  const trial = () => host.model().project.instances.trial
  try {
    await waitFor(() => expect(host.model().project.assets.book.workbookVersion, state().statusMessage ?? '').toBe(version(next)), { timeout: 4000 })
  } finally { ready.resolve() }
  await waitFor(() => expect(trial().data, state().statusMessage ?? '').toMatchObject({ html: expect.stringContaining('新稿') }))
  expect(JSON.parse(trial().authoring!.workbookProgram!.values).cells.A1).toBe(2)
}, 10000)
