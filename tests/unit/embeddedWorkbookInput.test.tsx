// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import * as workbook from '../../src/renderer/composition/embeddedWorkbook'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { EmbeddedWorkbookEditor } from '../../src/renderer/ui/workspaces/EmbeddedWorkbookEditor'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { discardPropertiesDrafts, flushPropertiesDrafts, hasPropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'

const owner = 'spring-trip'
const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
afterEach(() => {
  cleanup(); discardPropertiesDrafts(owner); vi.restoreAllMocks(); vi.unstubAllGlobals()
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

it.each(['enter', 'continue', 'finish', 'document', 'blur'])('hands early input only to the double-clicked cell on %s', async action => {
  const user = userEvent.setup()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 350))
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject('观察记录'), instanceId = project.rootIds[0]
  const sheet = '记录', cell = 'B3', assetId = 'signup', epoch = 'epoch'
  project.assets[assetId] = { id: assetId, path: 'workbooks/signup.xlsx', workbookVersion: 'v1' }
  project.instances[instanceId].authoring = { workbook: { assetId, sheet, range: 'A1:C4' } }
  const previous = useEditorStore.getState().courseView
  const courseView = { ...previous, project, activeDocumentId: owner,
    snapshot: { documentId: owner, epoch } as NonNullable<typeof previous.snapshot> }
  useEditorStore.setState({ courseView })
  onTestFinished(() => useEditorStore.setState({ courseView: previous }))
  const { courseKernel } = useEditorStore.getState()
  vi.spyOn(courseKernel, 'readView').mockReturnValue(courseView)
  const snapshot: Awaited<ReturnType<typeof workbook.readEmbeddedWorkbook>> = {
    binding: { path: 'glx:signup', fileVersion: 'v1', bindingVersion: 1 },
    bytes: new Uint8Array(), history: { entries: [], undoDepth: 0, redoDepth: 0 },
    inspection: { format: 'xlsx', sheets: [{ name: sheet, cells: [{ cell, value: 9 }] }] },
  }
  let ready!: () => void
  vi.spyOn(workbook, 'readEmbeddedWorkbook').mockReturnValue(new Promise(resolve => { ready = () => resolve(snapshot) }))
  const edit = vi.spyOn(workbook, 'editEmbeddedWorkbook').mockResolvedValue(snapshot)
  const host = document.createElement('div'), close = vi.fn()
  host.className = 'canvas-viewport'
  render(<><textarea aria-label="正文编辑" /><EmbeddedWorkbookEditor close={close} target={{
    instanceId, sheet, cell, assetId, host, direct: true, owner: { documentId: owner, epoch, assetId },
  }} /></>)
  vi.unstubAllGlobals() // Keep the grid's usual jsdom sizing path after mounting the floating frame.
  expect(screen.getByLabelText('记录!B3')).toHaveFocus()
  await user.keyboard(action === 'blur' || action === 'continue' ? '8' : '8{Enter}')
  const body = screen.getByLabelText('正文编辑')
  if (action === 'finish') await user.click(screen.getByText('完成编辑'))
  else if (action === 'document') await user.click(body)
  else if (action === 'blur') body.focus()
  expect(close).not.toHaveBeenCalled()
  await act(async () => { ready() })
  await screen.findByLabelText('单元格内容或公式')
  if (action === 'continue') {
    expect(screen.getByLabelText('记录!B3')).toHaveFocus()
    await user.keyboard('2')
    expect(screen.getByLabelText('记录!B3')).toHaveValue('82')
    expect(edit).not.toHaveBeenCalled()
  } else if (action === 'blur') {
    expect(screen.getByLabelText('记录!B3')).toHaveValue('9')
    expect(edit).not.toHaveBeenCalled()
  } else {
    if (action !== 'enter') await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(edit).toHaveBeenCalledOnce()
    expect(edit).toHaveBeenCalledWith(courseKernel, instanceId, snapshot.binding, { format: 'xlsx', edits: [{ sheet, cell, value: 8 }] })
  }
  if (action === 'document' || action === 'blur') expect(body).toHaveFocus()
})

it('drains the focused embedded cell once for GLX save and AI, retaining an unfinished composition', async () => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  const snapshot: OfficeDocumentSnapshot = {
    binding: { path: 'glx:signup', fileVersion: 'v1', bindingVersion: 1 },
    bytes: new Uint8Array(), history: { entries: [], undoDepth: 0, redoDepth: 0 },
    inspection: { format: 'xlsx', sheets: [
      { name: '其他', part: 'xl/worksheets/sheet1.xml', sheetId: '1', cells: [] },
      { name: '原表', part: 'xl/worksheets/sheet2.xml', sheetId: '2', cells: [{ cell: 'F1', value: 0.7 }] },
    ] },
  }
  let acknowledge!: (result: OfficeDocumentSnapshot) => void
  const onEdit = vi.fn(() => new Promise<OfficeDocumentSnapshot>(resolve => { acknowledge = resolve }))
  render(<XlsxFileEditor snapshot={snapshot} name="报名.xlsx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()}
    embedded={{ bindingKey: JSON.stringify([owner, 'epoch', 'workbook', 'table', 'signup']), sheet: '原表', cell: 'F1' }} />)
  const input = screen.getByLabelText('单元格内容或公式')
  expect(input).toHaveValue('0.7')
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '0.65' } })
  expect(hasPropertiesDrafts(owner)).toBe(true)
  await act(async () => { expect(await flushPropertiesDrafts(owner)).toBe(false) })
  expect(onEdit).not.toHaveBeenCalled()
  fireEvent.compositionEnd(input)
  await act(async () => {
    const save = flushPropertiesDrafts(owner), read = flushPropertiesDrafts(owner)
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledWith(snapshot.binding, { format: 'xlsx', edits: [{ sheet: '原表', cell: 'F1', value: 0.65 }] })
    acknowledge(snapshot)
    expect(await Promise.all([save, read])).toEqual([true, true])
  })
  expect(hasPropertiesDrafts(owner)).toBe(false)
})
