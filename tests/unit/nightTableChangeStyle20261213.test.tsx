// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { createCourseFromPptx } from '../../src/renderer/project/pptxCourseCreation'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { NativeTableProperties } from '../../src/renderer/ui/properties/NativeTableProperties'
import { discardPropertiesDrafts, PropertyDraftBoundary } from '../../src/renderer/ui/properties/PropertyControls'
import { pptxImportFixture } from '../fixtures/pptxImport'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const store = () => useEditorStore.getState()
afterEach(() => {
  cleanup()
  const id = store().courseView.activeDocumentId
  if (id) discardPropertiesDrafts(id)
  store().courseBridge.dispose()
})

function Panel() {
  const current = usePropertiesAuthoringBinding({ onReplaceImage() {} })
  if (current.kind !== 'slide-native' || current.view.type !== 'table' || !current.commands.table) throw new Error('Missing table')
  return <PropertyDraftBoundary bindingKey={current.draftBindingKey} onStale={() => {}}>
    <NativeTableProperties node={current.view} bindingKey={current.draftBindingKey} commands={current.commands.table} />
  </PropertyDraftBoundary>
}

it('retains the replaced run after a line break and the left run for insertion in an imported PPTX cell', async () => {
  const files = unzipSync(pptxImportFixture()), path = 'ppt/slides/slide1.xml'
  const run = (text: string, color: string) =>
    `<a:r><a:rPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r>`
  const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="18" name="Dark"/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="1143000"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
    <a:tblPr/><a:tblGrid><a:gridCol w="1905000"/></a:tblGrid><a:tr h="1143000"><a:tc>
    <a:txBody><a:bodyPr/><a:lstStyle/><a:p>${run('甲😀', 'FFFFFF')}</a:p>
      <a:p>${run('乙', 'FFFF00')}${run('丙', '00FF00')}</a:p></a:txBody>
    <a:tcPr><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:tcPr>
    </a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  files[path] = strToU8(strFromU8(files[path]!).replace('</p:spTree>', table + '</p:spTree>'))
  const { project, resources } = await createCourseFromPptx(zipSync(files), 'Dark')
  const id = Object.values(project.instances).find(instance => instance.name === 'Dark')!.id
  const host = await createV10StoreHost(project, resources, false)
  await store().connectCourseDocuments(host.api)
  store().selectNode(id)
  render(<Panel />)
  const field = screen.getByLabelText('单元格 第 1 行，第 1 列')
  expect(field).toHaveValue('甲😀\n乙丙')
  act(() => field.focus())
  for (const value of ['甲😀\n丁丙', '甲😀\n丁戊丙']) {
    await act(async () => {
      fireEvent.change(field, { target: { value } })
      await store().drainCourseDocument()
    })
  }
  await act(async () => { field.blur(); await store().drainCourseDocument() })
  await act(async () => { await host.api.save(host.first.documentId, 'dark.glx') })
  const loaded = await host.driver.load(host.disk.get('dark.glx')!)
  if (loaded.kind !== 'course-v10') throw new Error('Expected V10')
  const data = parseTableData(loaded.project.instances[id]!.data)
  const cell = data.rows[0]!.cells[0]!
  expect(cell.style?.fillColor).toBe('#1f2937')
  const runs = tableCellContent(cell).inlines.map(inline => inline.type === 'text'
    ? [inline.text, inline.style?.color ?? cell.style?.textColor ?? data.style.textColor] : null)
  expect(runs).toEqual([['甲😀', '#ffffff'], ['\n', '#1f2937'], ['丁戊', '#ffff00'], ['丙', '#00ff00']])
}, 90_000)
