import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import ExcelJS from 'exceljs'
import { afterEach, expect, it, vi } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { currentEmbeddedSources } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { CourseOriginalsDialog } from '../../src/renderer/documents/CourseOriginalsDialog'
import { editEmbeddedWorkbook, insertEmbeddedWorkbook, readEmbeddedWorkbook } from '../../src/renderer/composition/embeddedWorkbook'
import { hasNativeMediaDrop, insertNativeMediaDrop, useMediaImport, type MediaImportPorts } from '../../src/renderer/app/useMediaImport'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { writeWorkspaceEntryDrag, WORKSPACE_MEDIA_DRAG_TYPE } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
import { deliverWorkspaceMediaDrop } from '../../src/renderer/lessonWorkspace/workspaceMediaDrop'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { InsertEmbeddedWorkbook } from '../../src/renderer/composition/XlsxCourseTables'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import type { EmbeddedWorkbookRequest, EmbeddedWorkbookResult } from '../../src/shared/workbench/embeddedWorkbook'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => {
  cleanup()
  state().courseBridge.dispose()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

it('connects a continuous HTML program to a file through the originals dialog without inserting a worksheet view', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: projectEmbeddedWorkbook })
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject('预约'), id = project.rootIds[0]
  const html = '<h1>用户标题</h1><output></output><script>document.querySelector("output").value=workbook.sheet("报名").cell("B2")</script>'
  project.instances[id].data = { html }
  const host = await createV10StoreHost(project, undefined, false)
  await state().connectCourseDocuments(host.api)
  const inspect = async () => ({ projectId: project.id, revision: host.first.read().revision, internal: currentEmbeddedSources(host.model()) })
  const book = new ExcelJS.Workbook(), table = book.addWorksheet('报名')
  table.addRows([['地区', '人数'], ['东岸', 18]])
  const file = new File([], '活动.xlsx')
  file.arrayBuffer = async () => new Uint8Array(await book.xlsx.writeBuffer()).buffer
  render(<CourseOriginalsDialog documentId={host.first.documentId} epoch={host.first.read().epoch} inspect={inspect} place={false} close={vi.fn()} />)
  const settings = await screen.findByText('向网页提供 Excel 数据')
  fireEvent.click(settings.parentElement!.parentElement!.closest('details')!.querySelector('summary')!)
  fireEvent.click(settings)
  fireEvent.change(screen.getByLabelText('选择网页读取的 XLSX'), { target: { files: [file] } })
  fireEvent.change(await screen.findByLabelText('从表中添加单元格'), { target: { value: 'B2' } })
  expect(host.first.read().undoDepth).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: '联动网页' }))
  expect(await screen.findByRole('button', { name: '编辑工作簿' })).toBeVisible()
  expect(host.first.read().undoDepth).toBe(1)
  const model = host.model()
  expect(Object.keys(model.project.instances)).toEqual([id])
  const program = model.project.instances[id]
  expect(program.data).toMatchObject({ html })
  expect(JSON.parse(program.authoring!.workbookProgram!.values)).toEqual({ name: '报名', cells: { B2: 18 } })
  await act(async () => { await state().courseBridge.undo() })
  expect(currentEmbeddedSources(host.model()).map(item => item.format)).toEqual(['html'])
})

it('picks two B2 cells independently, preserves worksheet spelling and checks hidden rows on their own tab', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: projectEmbeddedWorkbook })
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject('场馆'), id = project.rootIds[0]
  project.instances[id].data = { html: '<p>预约表</p>' }
  const host = await createV10StoreHost(project, undefined, false)
  await state().connectCourseDocuments(host.api)
  const inspect = async () => ({ projectId: project.id, revision: host.first.read().revision, internal: currentEmbeddedSources(host.model()) })
  const book = new ExcelJS.Workbook()
  book.addWorksheet('户外').getCell('B2').value = 18
  const hall = book.addWorksheet('Hall West')
  hall.getCell('B2').value = 7
  hall.getCell('B3').value = 42
  hall.getRow(3).hidden = true
  book.addWorksheet("O'Brien, East").getCell('D4').value = 8
  const file = new File([], '场次.xlsx')
  file.arrayBuffer = async () => new Uint8Array(await book.xlsx.writeBuffer()).buffer
  render(<CourseOriginalsDialog documentId={host.first.documentId} epoch={host.first.read().epoch} inspect={inspect} place={false} close={vi.fn()} />)
  const settings = await screen.findByText('向网页提供 Excel 数据')
  fireEvent.click(settings.parentElement!.parentElement!.closest('details')!.querySelector('summary')!)
  fireEvent.click(settings)
  fireEvent.change(screen.getByLabelText('选择网页读取的 XLSX'), { target: { files: [file] } })
  const add = await screen.findByLabelText('从表中添加单元格')
  fireEvent.change(add, { target: { value: 'B2' } })
  fireEvent.change(screen.getByLabelText('选格工作表'), { target: { value: 'Hall West' } })
  expect(screen.getByRole('option', { name: 'B2 · 7' })).toBeEnabled()
  fireEvent.change(add, { target: { value: 'B2' } })
  const input = screen.getByLabelText('网页读取的单元格')
  expect(input).toHaveValue("B2, 'Hall West'!B2")
  expect(screen.getByText(`workbook.sheet("Hall West").cell('B2')`)).toBeVisible()
  fireEvent.change(input, { target: { value: "B2, 'Hall West'!B3" } })
  expect(screen.getByText(/B3 在隐藏行或列/)).toBeVisible()
  expect(screen.getByRole('button', { name: '联动网页' })).toBeDisabled()
  fireEvent.change(input, { target: { value: "$b$2 Hall West!b2，'O''Brien, East'!$d$4、户外!B2" } })
  fireEvent.click(screen.getByRole('button', { name: '联动网页' }))
  expect(await screen.findByText(/向网页提供 Excel 数据.*3 张表/)).toBeVisible()
  expect(screen.getByText(/已向网页提供读数 · 独立内嵌/)).toBeVisible()
  expect(screen.getByText(/已向网页提供「场次.xlsx」的所选读数。请试运行核对页面数值/)).toBeVisible()
  expect(screen.queryByText(/网页正在读取/)).toBeNull()
  const link = host.model().project.instances[id].authoring!.workbookProgram!
  expect(link.read).toEqual(['B2', "'Hall West'!B2", "'O''Brien, East'!D4"])
  expect(JSON.parse(link.values)).toEqual({ name: '户外', cells: { B2: 18 },
    additional: [{ name: 'Hall West', cells: { B2: 7 } }, { name: "O'Brien, East", cells: { D4: 8 } }] })
  expect(host.first.read().undoDepth).toBe(1)
})

it('selects plain visible cells, preserves the last readings on detach and switches to and from trial mode', async () => {
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true }, close() {} })
  const project = createBlankCourseProjectV10()
  const html = `<p>人数</p><script>const s = workbook.sheet("报名");document.body.append(s.cell('B2'),s.cell('C2'))</script>`
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.instances.web = { id: 'web', definitionId: WEB_DEFINITION.id, name: '名单', data: { html } }
  project.instances[project.rootIds[0]].childIds = ['web']
  const host = await createV10StoreHost(project, undefined, false)
  await state().connectCourseDocuments(host.api)
  const { courseKernel: kernel } = state()
  const book = new ExcelJS.Workbook()
  const roster = book.addWorksheet('报名')
  roster.addRows([['编号', '班级', '报名', '集合\n地点'], ['内部编号', '甲班', 0], ['保留', '未公开', 48]])
  roster.getColumn(1).hidden = true
  roster.getRow(3).hidden = true
  const trial = book.addWorksheet('试算')
  trial.getCell('B2').value = 2
  trial.getCell('B2').dataValidation = { type: 'whole', operator: 'between', formulae: [1, 3] }
  trial.getCell('C2').value = { formula: 'B2*2', result: 4 }
  const embeddedWorkbook = vi.fn(projectEmbeddedWorkbook)
  vi.stubGlobal('desktopAPI', { embeddedWorkbook })
  const id = await insertEmbeddedWorkbook(kernel, kernel.captureTarget(), { bytes: new Uint8Array(await book.xlsx.writeBuffer()) })
  const program = () => host.model().project.instances.web
  const link = () => program().authoring?.workbookProgram
  const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  render(<Inspector />)
  fireEvent.click(screen.getByText('显示范围与网页联动'))
  expect(await screen.findByLabelText('联动方式')).toHaveValue('read')
  expect(screen.queryByLabelText('开放试算的输入格')).toBeNull()
  expect(screen.getByRole('button', { name: '联动网页' })).toBeDisabled()
  expect(screen.queryByRole('option', { name: /内部编号|未公开/ })).toBeNull()
  expect(screen.getByRole('option', { name: /D1 · 集合\s+地点/ })).toBeEnabled()
  set('网页读取的单元格', 'A2')
  expect(screen.getByText(/A2 在隐藏行或列/)).toBeVisible()
  expect(screen.getByRole('button', { name: '联动网页' })).toBeDisabled()
  set('网页读取的单元格', '')
  set('从表中添加单元格', 'B2')
  for (const name of ['C2 0', 'B2 甲班']) {
    click('从表中点选')
    fireEvent.click(screen.getByRole('gridcell', { name }))
    click('使用选区')
  }
  expect(screen.getByLabelText('网页读取的单元格')).toHaveValue('B2, C2')
  expect(link()).toBeUndefined()
  expect(screen.getByText("s.cell('B2')")).toBeVisible()
  click('联动网页')
  await waitFor(() => expect(link()?.read).toEqual(['B2', 'C2']))
  expect(link()?.input).toBeUndefined()
  expect(link()?.range).toBeUndefined()
  expect(JSON.parse(link()!.values)).toEqual({ name: '报名', cells: { B2: '甲班', C2: 0 } })
  expect(embeddedWorkbook.mock.calls.every(([request]) => !request.selection)).toBe(true)
  const before = link()!.values
  click('解除网页联动')
  await waitFor(() => expect(program().authoring?.workbookSnapshot).toBe(before))
  expect(link()).toBeUndefined()
  expect(screen.getByText(/已解除联动/)).toBeVisible()
  await act(async () => {
    const { binding } = await readEmbeddedWorkbook(kernel, id)
    await editEmbeddedWorkbook(kernel, id, binding, { format: 'xlsx', edits: [{ sheet: '报名', cell: 'C2', value: 12 }] })
  })
  expect(program().authoring?.workbookSnapshot).toBe(before)
  set('联动方式', 'trial')
  set('试算结果工作表', '试算')
  set('试算结果范围', 'C2:C2')
  click('从表中框选')
  fireEvent.click(screen.getByRole('gridcell', { name: 'B1 班级' }))
  fireEvent.click(await screen.findByRole('gridcell', { name: 'C2 12' }), { shiftKey: true })
  click('使用选区')
  expect(screen.getByLabelText('显示范围')).toHaveValue('B1:C2')
  expect(screen.getByLabelText('试算结果范围')).toHaveValue('C2:C2')
  expect(screen.getByLabelText('开放试算的输入格')).toHaveValue('B2')
  click('联动网页')
  await waitFor(() => expect(link()?.input).toBe('B2'))
  expect(program().authoring?.workbookSnapshot).toBeUndefined()
  expect(JSON.parse(link()!.values).columns.C2).toEqual(['2', '4', '6'])
  set('联动方式', 'read')
  set('读取工作表', '报名')
  set('网页读取的单元格', '$b$2，c2 B2')
  click('更新联动')
  await waitFor(() => expect(link()?.sheet).toBe('报名'))
  expect(JSON.parse(link()!.values)).toEqual({ name: '报名', cells: { B2: '甲班', C2: 12 } })
  expect(program().data).toMatchObject({ html })
}, 20000)

it('uses the open draft for insertion and native drops, edits a shared crop and wires the chosen program', async () => {
  const project = createBlankCourseProjectV10()
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.instances.web = { id: 'web', definitionId: WEB_DEFINITION.id, name: '出发', data: { html: '<p>家长手册</p>' } }
  project.instances[project.rootIds[0]].childIds = ['web']
  const host = await createV10StoreHost(project, undefined, false)
  await state().connectCourseDocuments(host.api)
  const path = 'D:/课程/报名.xlsx', name = '报名.xlsx', bytes = new Uint8Array([1, 7])
  const snapshot: EmbeddedWorkbookResult['snapshot'] = { binding: { path, fileVersion: 'draft', bindingVersion: 2 },
    bytes, draftDirty: true, history: { undoDepth: 1, redoDepth: 0, entries: [] },
    inspection: { format: 'xlsx', sheets: [{ name: '春游', part: 'xl/worksheets/sheet1.xml',
      cells: [{ cell: 'A1', value: '报名' }, { cell: 'C3', value: 23 }, { cell: 'F1', value: .7 },
        { cell: 'I1', value: '暂缓', formula: 'IF(C3<24,"暂缓","成行")' }],
      dataValidations: [{ id: 'choice', message: '', enforce: true, ranges: ['C3'], supported: true,
        rule: { kind: 'number', minimum: 23, maximum: 24, whole: true } }] }] } }
  const prepareOfficeFiles = vi.fn(async () => true)
  const workbookTabs = { tabs: [{ id: 'tab', name, path, kind: 'spreadsheet' as const, dirty: true, lesson: null }],
    prepareOfficeFiles }
  const embeddedWorkbook = vi.fn(async (request: EmbeddedWorkbookRequest) => ({
    snapshot: { ...snapshot, bytes: request.bytes }, series: request.selection && { input: 'C3', minimum: 23, maximum: 24,
      original: 23, cells: [{ cell: 'I1', values: ['暂缓', '成行'] }] },
  }))
  vi.stubGlobal('desktopAPI', { embeddedWorkbook, getPathForFile: () => path, officeDocument: async () => snapshot })
  render(<WorkspaceMediaSourceProvider directory="D:/课程" workbookTabs={workbookTabs}>
    <InsertEmbeddedWorkbook /><Inspector />
  </WorkspaceMediaSourceProvider>)
  const click = (name: string) => act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
    await Promise.resolve()
    await state().drainCourseDocument()
  })
  await click('插入当前稿')
  expect(prepareOfficeFiles).toHaveBeenCalledWith([path])
  const id = state().courseView.selectedInstanceId!
  const workbook = () => host.model().project.instances[id].authoring!.workbook!
  expect(Array.from(host.model().resources.assets[workbook().assetId])).toEqual([...bytes])
  fireEvent.click(screen.getByText('显示范围与网页联动'))
  fireEvent.change(await screen.findByLabelText('显示范围'), { target: { value: 'A1:C3' } })
  await click('更新显示区域')
  expect(workbook().range).toBe('A1:C3')
  fireEvent.change(screen.getByLabelText('试算结果范围'), { target: { value: 'H1:I4' } })
  fireEvent.change(screen.getByLabelText('另供网页读取的单元格'), { target: { value: 'f1' } })
  await click('联动网页')
  expect(host.model().project.instances.web.authoring?.workbookProgram).toMatchObject({
    assetId: workbook().assetId, input: 'C3', range: 'H1:I4', sheet: '春游', read: ['F1'],
  })
  expect(host.first.read().undoDepth).toBe(3)
  const chooser = screen.getByLabelText('已有工作簿')
  fireEvent.change(chooser, { target: { value: workbook().assetId } })
  await click('共享原件')
  expect(host.model().project.instances[state().courseView.selectedInstanceId!].authoring?.workbook).toEqual(workbook())
  expect(Object.keys(host.model().project.assets)).toHaveLength(1)
  await click('独立副本')
  expect(Object.keys(host.model().project.assets)).toHaveLength(2)
  const kernel = state().courseKernel
  const file = new File(['old'], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  expect(hasNativeMediaDrop({ types: ['Files'], items: [{ type: file.type, kind: 'file' }] } as unknown as DataTransfer)).toBe(true)
  await act(async () => {
    const dropped = await insertNativeMediaDrop(kernel, kernel.captureTarget(), [file], { x: 72, y: 40 }, workbookTabs)
    const instance = host.model().project.instances[dropped.instanceIds[0]]
    expect(instance.frame?.transform.slice(4)).toEqual([72, 40])
    expect(Array.from(host.model().resources.assets[instance.authoring!.workbook!.assetId])).toEqual([...bytes])
  })

  const drag = new Map<string, string>()
  writeWorkspaceEntryDrag({ setData: (type, value) => drag.set(type, value), effectAllowed: 'uninitialized' },
    'course', [{ status: 'accessible', kind: 'file', entryId: 'registration', name }])
  const files = (async (request: WorkspaceFilesRequest) => {
    if (request.type === 'root') return { workspaceId: 'course', rootEntryId: 'root' }
    if (request.type === 'resolve') return { workspaceId: 'course', entryId: request.entryId, kind: 'file', resolvedPath: path }
    throw new Error('Workbook must use the Office reader.')
  }) as WorkspaceFilesAPI
  const importer = renderHook(() => useMediaImport({ kernel } as MediaImportPorts))
  const captured = kernel.captureTarget()
  await act(async () => {
    const result = await deliverWorkspaceMediaDrop(drag.get(WORKSPACE_MEDIA_DRAG_TYPE)!,
      { directory: 'D:/课程', files, workbookTabs }, { surface: 'slide', x: 96, y: 38 },
      { captured, documentId: captured.documentId, projectId: captured.project.id, revision: captured.project.revision,
        locationId: captured.surfaceId!, surfaceId: captured.surfaceId!, sessionGeneration: captured.activation! },
      importer.result.current.importWorkspaceMedia)
    expect(result).toMatchObject({ ok: true })
    const instance = host.model().project.instances[state().courseView.selectedInstanceId!]
    expect(instance.frame?.transform.slice(4)).toEqual([96, 38])
    expect(instance.authoring?.workbook?.sheet).toBe('春游')
  })
})
