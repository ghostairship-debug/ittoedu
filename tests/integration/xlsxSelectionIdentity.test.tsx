import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { parseTableData } from '../../src/components/table/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { operateOfficeDocument } from '../../src/main/workbench/officeDocumentDesktopService'
import { InsertXlsxTable, XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { XlsxChartSourceTabs } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import type { OfficeEditContent } from '../../src/shared/workbench/officeFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

let host: DocumentHostService
vi.mock('electron', () => ({ app: { getPath: () => '', getAppPath: () => '', isPackaged: false }, net: {} }))
vi.mock('../../src/main/workbench/documentHost', () => ({ documentHost: () => host }))
vi.mock('../../src/main/workbench/workspaceFilesDesktopService', () => ({ assertAuthorizedWorkspacePath: async (file: string) => file }))

const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); store().courseBridge.dispose(); officeFocus.setOpenFiles([], null) })

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'sheet-identity-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, '记录.xlsx')
  const original = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: '备注', rows: [['说明']] }, { name: '原表', rows: [['班级', '人数'], ['甲', 42], ['乙', 43]] },
  ] })
  await writeFile(path, original.bytes)
  async function open() {
    host = new DocumentHostService(join(root, 'cache'))
    return (await operateOfficeDocument({ type: 'office-document.open', path, draft: true }))!
  }
  let snapshot = await open()
  const course = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await store().connectCourseDocuments(course.api)
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], null)
  const sheet = (source: OfficeDocumentSnapshot) => {
    if (source.inspection.format !== 'xlsx') throw new Error('Expected workbook')
    return source.inspection.sheets[1]
  }
  const { part, sheetId } = sheet(snapshot)
  officeFocus.updateLocation(path, { sheet: '原表', part, range: 'A1:B3' })
  const panels = () => <XlsxChartSourceTabs value={[{ id: 'wb', name: '记录.xlsx', kind: 'spreadsheet', path,
    dirty: !!snapshot.draftDirty, lesson: null, officeSnapshot: snapshot }]}>
    <XlsxCourseTables><InsertXlsxTable /><Inspector /></XlsxCourseTables>
  </XlsxChartSourceTabs>
  const view = render(panels())
  const click = (name: string) => act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
    await store().courseBridge.drain()
  })
  const cell = () => screen.getByLabelText('单元格 第 2 行，第 2 列')
  await click('从 Excel 选区插入表格')
  expect(cell()).toHaveValue('42')
  act(() => officeFocus.updateLocation(path, { sheet: '备注', range: 'A1' }))
  return {
    course, cell, part, sheetId, path, click,
    async edit(edits: Extract<OfficeEditContent, { format: 'xlsx' }>['edits']) {
      snapshot = (await operateOfficeDocument({ type: 'office-document.edit', binding: snapshot.binding, content: { format: 'xlsx', edits } }))!
    },
    async externalEdit(edits: Extract<OfficeEditContent, { format: 'xlsx' }>['edits']) {
      await operateOfficeDocument({ type: 'office-document.close', path, discard: false })
      const changed = await applyOfficeContent(snapshot.bytes, { operation: 'edit', format: 'xlsx', edits })
      await writeFile(path, changed.bytes)
      snapshot = await open()
    },
    async reopen() {
      await operateOfficeDocument({ type: 'office-document.save', binding: snapshot.binding })
      await operateOfficeDocument({ type: 'office-document.close', path, discard: false })
      snapshot = await open()
      return sheet(snapshot)
    },
    async undoWorkbookEdit() {
      snapshot = (await operateOfficeDocument({ type: 'office-document.undo', binding: snapshot.binding }))!
    },
    async refresh() {
      view.rerender(panels())
      await click('从原选区刷新')
    },
  }
}

it('follows an original worksheet through a rename when another sheet takes the old name', async () => {
  const f = await fixture()
  await f.edit([{ type: 'sheetRename', sheet: '原表', name: '改名' }, { type: 'sheetAdd', name: '原表' },
    { sheet: '改名', cell: 'B2', value: 45 }])
  await f.refresh()
  expect(f.cell()).toHaveValue('45')
  await act(async () => { await store().courseBridge.undo() })
  expect(f.cell()).toHaveValue('42')
  await act(async () => { await store().courseBridge.redo() })
  await f.edit([{ sheet: '改名', cell: 'B2', value: 48 }])
  await f.reopen()
  await f.refresh()
  expect(f.cell()).toHaveValue('48')
  const id = store().courseView.selectedInstanceId!
  await act(async () => { await f.course.api.save(f.course.first.documentId, 'result.glx') })
  const saved = await f.course.driver.load(f.course.disk.get('result.glx')!)
  if (saved.kind !== 'course-v10') throw new Error('Expected a course')
  expect(parseTableData(saved.project.instances[id].data).rows[1].cells[1].text).toBe('48')
  expect(JSON.stringify(saved.project)).not.toContain('记录.xlsx')
}, 30000)

it('reads the original cells after inserting rows and columns on either side of a rename', async () => {
  const f = await fixture()
  const last = () => screen.getByLabelText('单元格 第 3 行，第 2 列')
  await f.edit([{ type: 'insertRows', sheet: '原表', index: 3, count: 1 },
    { sheet: '原表', cell: 'A3', value: '丙' }, { sheet: '原表', cell: 'B3', value: 999 },
    { type: 'sheetRename', sheet: '原表', name: '改名' },
    { type: 'insertColumns', sheet: '改名', index: 2, count: 1 }, { sheet: '改名', cell: 'C4', value: 52 }])
  await f.refresh()
  expect(f.cell()).toHaveValue('42')
  expect(last()).toHaveValue('52')
  await f.edit([{ sheet: '改名', cell: 'C4', value: 53 }])
  await f.reopen()
  await f.refresh()
  expect(last()).toHaveValue('53')
  expect(screen.getByText('记录.xlsx · 改名!A1:C4')).toBeInTheDocument()
  await f.undoWorkbookEdit()
  await f.undoWorkbookEdit()
  await f.refresh()
  expect(last()).toHaveValue('43')
}, 30000)

it('retains the prior movement across an external value edit and a new local save without treating them as undo', async () => {
  const f = await fixture()
  const last = () => screen.getByLabelText('单元格 第 3 行，第 2 列')
  await f.edit([{ type: 'insertRows', sheet: '原表', index: 3, count: 1 },
    { sheet: '原表', cell: 'A3', value: '乙' }, { sheet: '原表', cell: 'B3', value: 999 }])
  await f.reopen()
  await f.externalEdit([{ sheet: '原表', cell: 'B4', value: 57 }])
  await f.refresh()
  expect(last()).toHaveValue('57')
  await f.edit([{ sheet: '原表', cell: 'B4', value: 58 }])
  await f.reopen()
  await f.refresh()
  expect(last()).toHaveValue('58')
  await f.externalEdit([{ type: 'insertRows', sheet: '原表', index: 4, count: 1 },
    { sheet: '原表', cell: 'A4', value: '乙' }, { sheet: '原表', cell: 'B4', value: 998 }])
  await f.refresh()
  expect(last()).toHaveValue('58')
  expect(screen.getByRole('alert')).toHaveTextContent('重新选择')
}, 30000)

it.each(['无关表', '原表'])('keeps the original values when a new sheet %s reuses both the part and numeric id', async name => {
  const f = await fixture()
  await f.edit([{ type: 'sheetDelete', sheet: '原表' }])
  await f.edit([{ type: 'sheetAdd', name }, { sheet: name, cell: 'A1', value: '班级' }, { sheet: name, cell: 'B1', value: '人数' },
    { sheet: name, cell: 'A2', value: '甲' }, { sheet: name, cell: 'B2', value: 999 },
    { sheet: name, cell: 'A3', value: '乙' }, { sheet: name, cell: 'B3', value: 1000 }])
  expect(await f.reopen()).toMatchObject({ name, part: f.part, sheetId: f.sheetId })
  const depth = f.course.first.read().undoDepth
  await f.refresh()
  expect(f.cell()).toHaveValue('42')
  expect(f.course.first.read().undoDepth).toBe(depth)
  expect(screen.getByRole('alert')).toHaveTextContent('重新选择')
  if (name === '原表') {
    await f.undoWorkbookEdit()
    await f.undoWorkbookEdit()
    await f.edit([{ sheet: '原表', cell: 'B2', value: 51 }])
    await f.refresh()
    expect(f.cell()).toHaveValue('51')
  } else {
    fireEvent.focus(f.cell())
    fireEvent.change(f.cell(), { target: { value: '88' } })
    await act(async () => { fireEvent.blur(f.cell()); await store().drainCourseDocument() })
    act(() => officeFocus.updateLocation(f.path, { sheet: name, part: f.part, range: 'A1:B3' }))
    expect(f.cell()).toHaveValue('88')
    const other = () => screen.getByLabelText('单元格 第 3 行，第 2 列')
    expect(other()).toHaveValue('43')
    await f.click('改用「记录.xlsx · 无关表!A1:B3」刷新')
    expect(f.cell()).toHaveValue('88')
    expect(other()).toHaveValue('1000')
    await f.edit([{ sheet: name, cell: 'B3', value: 1001 }])
    await f.refresh()
    expect(f.cell()).toHaveValue('88')
    expect(other()).toHaveValue('1001')
  }
}, 30000)
