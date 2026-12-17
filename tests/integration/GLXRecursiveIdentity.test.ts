import ExcelJS from 'exceljs'
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { editEmbeddedWorkbook, extractEmbeddedWorkbook, insertEmbeddedWorkbook, readEmbeddedWorkbook } from '../../src/renderer/composition/embeddedWorkbook'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

it('keeps two shared views and an independent copy editable after a GLX-only handoff', async () => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet('报名').addRows([['班级', '人数'], ['乙班', 23]])
  const extracted: Uint8Array[] = []
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: projectEmbeddedWorkbook,
    extractWorkbook: async ({ bytes }: { bytes: Uint8Array }) => { extracted.push(bytes); return true } })
  const host = await createV10StoreHost(createBlankCourseProjectV10())
  const { kernel, bridge } = host
  try {
    const first = await insertEmbeddedWorkbook(kernel, kernel.captureTarget(), {
      name: '报名.xlsx', bytes: new Uint8Array(await book.xlsx.writeBuffer()),
    })
    const assetId = host.model().project.instances[first].authoring!.workbook!.assetId
    const other = await insertEmbeddedWorkbook(kernel, kernel.captureTarget(), { assetId, range: 'B2:B2' })
    const copy = await insertEmbeddedWorkbook(kernel, kernel.captureTarget(), {
      name: '报名 副本.xlsx', bytes: host.model().resources.assets[assetId],
    })
    const edit = async (id: string, value: number) => {
      const { binding } = await readEmbeddedWorkbook(kernel, id)
      await editEmbeddedWorkbook(kernel, id, binding, { format: 'xlsx', edits: [{ sheet: '报名', cell: 'B2', value }] })
    }
    const check = (shared: number, own: number) => {
      const { instances } = kernel.captureTarget().project
      for (const id of [first, other, copy]) {
        const { html } = instances[id].data as { html: string }
        expect(new DOMParser().parseFromString(html, 'text/html').querySelector('[data-cell=B2]')?.textContent)
          .toBe(String(id === copy ? own : shared))
      }
    }
    await edit(other, 27)
    check(27, 23)
    await bridge.undo()
    check(23, 23)
    await bridge.redo()
    expect(await bridge.save()).toBe(true)
    await bridge.close(host.first.documentId)
    const reopened = await host.api.open('saved.glx')
    await bridge.activate(reopened.documentId)
    check(27, 23)
    await edit(copy, 19)
    check(27, 19)
    for (const id of [first, copy]) await extractEmbeddedWorkbook(kernel, id)
    const values = await Promise.all(extracted.map(async bytes => {
      const file = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(bytes).buffer)
      return file.getWorksheet('报名')!.getCell('B2').value
    }))
    expect(values).toEqual([27, 19])
  } finally {
    bridge.dispose()
    vi.unstubAllGlobals()
  }
})
