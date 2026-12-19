import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import ExcelJS from 'exceljs'
import { afterEach, expect, it, vi } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { planProgramWorkbook } from '../../src/core/course/embeddedWorkbook'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { editEmbeddedWorkbook, readEmbeddedWorkbook } from '../../src/renderer/composition/embeddedWorkbook'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { ScenePanel } from '../../src/renderer/ui/ScenePanel'
import { inspectProgramDataRows } from '../../src/shared/html/programDataRows'
import { projectWorkbookRuntime } from '../../src/shared/workbench/workbookRuntime'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const store = useEditorStore.getState
afterEach(() => { cleanup(); store().courseBridge.dispose(); vi.unstubAllGlobals() })

it('uses the chosen open cell, follows later edits and freezes the latest value on unlink', async () => {
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: projectEmbeddedWorkbook })
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject('库存'), id = project.rootIds[0]
  project.instances[id].data = { html: '<script>window.stock={items:[{name:"纸",count:4},{name:"笔",count:4}]}</script>' }
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const kernel = store().courseKernel, target = kernel.captureTarget()
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('登记')
  sheet.getCell('A1').value = 4
  sheet.getCell('A2').value = 7
  sheet.getCell('A3').value = 8
  const edits = await planProgramWorkbook(target, { name: '库存.xlsx', bytes: new Uint8Array(await book.xlsx.writeBuffer()) },
    id, { sheet: '登记' }, ['A1', 'A2'], projectEmbeddedWorkbook)
  await kernel.editCaptured(kernel.capture(edits, target))
  const counts = () => {
    const { html } = projectWorkbookRuntime(host.model().project.instances[id]).data as { html: string }
    const source = [...new DOMParser().parseFromString(html, 'text/html').scripts].map(s => s.textContent).join('\n')
    return new Function('window', source + '\nreturn window.stock.items.map(item=>item.count)')({})
  }
  render(<ScenePanel />)
  fireEvent.click(screen.getByLabelText('编辑数据「笔」'))
  const select = () => screen.getByLabelText('数量来源')
  expect(select()).toHaveDisplayValue('独立值')
  expect(screen.queryByText(/登记!A3/)).toBeNull()
  expect(counts()).toEqual([4, 4])
  const pick = async (value: string) => act(async () => { fireEvent.change(select(), { target: { value } }) })
  await pick((screen.getByRole('option', { name: /登记!A2/ }) as HTMLOptionElement).value)
  expect(counts()).toEqual([4, 7])
  await act(async () => {
    const { binding } = await readEmbeddedWorkbook(kernel, id)
    await editEmbeddedWorkbook(kernel, id, binding, { format: 'xlsx', edits: [{ sheet: '登记', cell: 'A2', value: 0 }] })
  })
  expect(counts()).toEqual([4, 0])
  expect(select()).toHaveDisplayValue('登记!A2 · 0')
  await pick('')
  expect(select()).toHaveDisplayValue('独立值')
  expect(counts()).toEqual([4, 0])
  await act(async () => { await store().courseBridge.undo() })
  expect(select()).toHaveDisplayValue('登记!A2 · 0')
})

it('keeps a parameter called window separate from a global data source', () => {
  expect(inspectProgramDataRows('function f(window){window.a=[{units:2}]}', undefined, 'module')).toEqual([])
})
