import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { workspaceSourceUses } from '../../src/main/workbench/workspaceLinks'
import { insertEmbeddedOffice } from '../../src/renderer/composition/embeddedOffice'
import * as preview from '../../src/renderer/composition/officePreview'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('follows two hidden workbook copies into one Word paragraph and its PPT view until the last placement is removed', async () => {
  const title = '甲班 20 人，乙班 30 人'
  const sheet = (a: number, b: number) => applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: '报名', rows: [[a, b]] }] })
  const [initial, changed, doc, deck] = await Promise.all([
    sheet(20, 30), sheet(23, 34),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: title }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title }] }),
  ])
  const [first, slide] = await Promise.all([
    projectEmbeddedOffice({ id: 'word', format: 'docx', bytes: doc.bytes, fieldEdit: {
      type: 'bind', id: 'a', paragraphId: 'p0', start: title.indexOf('20'), text: '20', value: '20',
    } }),
    projectEmbeddedOffice({ id: 'ppt', format: 'pptx', bytes: deck.bytes }),
  ])
  const [word, ppt] = await Promise.all([
    projectEmbeddedOffice({ id: 'word', format: 'docx', bytes: first.bytes, fieldEdit: {
      type: 'bind', id: 'b', paragraphId: 'p0', start: title.indexOf('30'), text: '30', value: '30',
    } }),
    projectEmbeddedOffice({ id: 'ppt', format: 'pptx', bytes: deck.bytes, fieldEdit: {
      type: 'bind', id: 'summary', paragraphId: slide.fieldInfo!.paragraphs.find(p => p.text === title)!.id,
      start: 0, text: title, value: title,
    } }),
  ])
  const workspaceId = 'trip', source = '报名.xlsx', orphan = '过期资料.xlsx', notice = '通知.docx'
  const project = createBlankCourseProjectV10()
  const assets: Record<string, Uint8Array> = { word: word.bytes, ppt: ppt.bytes }
  const workbookVersion = resourceContentSha256(initial.bytes)
  for (const id of ['left', 'right', 'unused']) {
    project.assets[id] = { id, path: 'workbooks/' + id + '.xlsx', filename: id + '.xlsx', workbookVersion,
      workspaceLink: { mode: 'live', path: id === 'unused' ? orphan : source, version: workbookVersion } }
    assets[id] = initial.bytes
  }
  project.assets.word = { id: 'word', path: 'office/notice.docx', officeVersion: word.binding.fileVersion,
    workspaceLink: { mode: 'manual', path: notice, version: word.binding.fileVersion },
    officeCells: { a: { assetId: 'left', sheet: '报名', cell: 'A1' }, b: { assetId: 'right', sheet: '报名', cell: 'B1' } } }
  project.assets.ppt = { id: 'ppt', path: 'office/slide.pptx', officeVersion: ppt.binding.fileVersion,
    officeCells: { summary: { assetId: 'word', target: { kind: 'field', id: 'a' } } } }
  const h = await createV10StoreHost(project, { assets, components: {} }, false)
  await state().connectCourseDocuments(h.api)
  const kernel = state().courseKernel
  const reads: string[] = [], saved = new Map([[source, initial.bytes], [orphan, initial.bytes], [notice, word.bytes]])
  const subscribers = new Set<(event: WorkspaceFilesChange) => void>()
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type === 'workspace-links' && req.request.action === 'read') {
      const { path } = req.request, bytes = saved.get(path)!
      reads.push(path)
      return { path, name: path, bytes, version: resourceContentSha256(bytes) }
    }
    throw new Error('Unexpected operation: ' + JSON.stringify(req))
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { subscribers.add(listener); return () => subscribers.delete(listener) }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedWorkbook: projectEmbeddedWorkbook, embeddedOffice: projectEmbeddedOffice })
  vi.spyOn(preview, 'buildEmbeddedOfficeHtml').mockImplementation(async ({ inspection }) => {
    if (inspection.format !== 'pptx') throw new Error('只有 PPT 在画布上。')
    return inspection.slides[0].shapes.map(shape => shape.text).join('')
  })
  const view = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format: 'pptx', assetId: 'ppt' })
  const uses = () => workspaceSourceUses('行程.glx', h.driver.serialize(h.model()))
  const displayed = () => (h.model().project.instances[view].data as { html: string }).html
  const verify = (text: string, version: string) => {
    const { project, resources } = h.model()
    expect(displayed()).toBe(text)
    expect(inspectOfficeContent(resources.assets.word, 'docx')).toMatchObject({ paragraphs: [{ text }] })
    expect(inspectOfficeContent(resources.assets.ppt, 'pptx')).toMatchObject({
      slides: [{ shapes: expect.arrayContaining([expect.objectContaining({ text })]) }],
    })
    for (const id of ['left', 'right']) expect(project.assets[id]).toMatchObject({ workbookVersion: version, workspaceLink: { version } })
    expect(project.assets.unused.workbookVersion).toBe(workbookVersion)
  }
  const notify = (...changedPaths: string[]) => act(async () => {
    for (const send of subscribers) send({ workspaceId, changedPaths })
  })
  render(<WorkspaceMediaSourceProvider directory="D:/春游" files={files}>
    <XlsxCourseTables><span /></XlsxCourseTables>
  </WorkspaceMediaSourceProvider>)
  await waitFor(() => expect(reads).toContain(source))
  expect((await uses()).map(item => item.source).sort()).toEqual([source, source, notice].sort())
  const depth = h.first.read().undoDepth
  verify(title, workbookVersion)
  saved.set(source, changed.bytes)
  await notify(source)
  const updated = '甲班 23 人，乙班 34 人'
  await waitFor(() => expect(displayed(), state().statusMessage ?? '').toBe(updated))
  verify(updated, resourceContentSha256(changed.bytes))
  expect(h.first.read().undoDepth).toBe(depth + 1)
  await act(async () => { await state().courseBridge.undo() })
  verify(title, workbookVersion)
  expect(reads).not.toContain(orphan)
  await act(async () => { await kernel.edit([{ type: 'instance.remove', instanceId: view }]) })
  expect(h.model().project.assets.left).toBeDefined()
  expect(await uses()).toEqual([])
  const readCount = reads.length
  await notify(source, notice, orphan)
  expect(reads).toHaveLength(readCount)
}, 15000)
