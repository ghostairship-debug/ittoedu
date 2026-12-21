// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { GlxOfficeEditor } from '../../src/renderer/glx/GlxOfficeEditor'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import type { OfficeEditContent } from '../../src/shared/workbench/officeFiles'
import { pptxImportFixture } from '../fixtures/pptxImport'
import { pptxGlx } from '../helpers/pptxGlx'
afterEach(cleanup)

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

  const id = 'Dark.pptx'
  let snapshot = await projectEmbeddedOffice({ id, format: 'pptx', bytes: await pptxGlx(zipSync(files)) })
  let revision = 1
  const read = async () => ({ inspection: snapshot.inspection, revision, binding: { ...snapshot.binding, path: id } })
  render(<GlxOfficeEditor path={id} revision={1} inspect={read} onClose={() => undefined} point={{ shapeId: '18', x: 0, y: 0 }}
    edit={async (input, expected) => {
      expect(expected).toBe(revision)
      const { expectedVersion, content } = input as { expectedVersion: string; content: Extract<OfficeEditContent, { format: 'pptx' }> }
      snapshot = await projectEmbeddedOffice({ id, format: 'pptx', bytes: snapshot.bytes, expectedVersion, content })
      revision++
      return read()
    }} />)
  const field = await screen.findByLabelText('单元格 第 1 行，第 1 列') as HTMLTextAreaElement
  expect(field.value).toBe('甲😀\n乙丙')
  for (const value of ['甲😀\n丁丙', '甲😀\n丁戊丙']) {
    fireEvent.change(field, { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: '应用到工程' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('修改写入当前工程'))
    expect(field.value).toBe(value)
  }
  const bytes = await pptxGlx(snapshot.bytes)
  const slide = new DOMParser().parseFromString(strFromU8(unzipSync(bytes)[path]), 'application/xml')
  const cell = slide.getElementsByTagNameNS('*', 'tc')[0]
  expect(cell.getElementsByTagNameNS('*', 'p')).toHaveLength(2)
  expect(cell.getElementsByTagNameNS('*', 'tcPr')[0].getElementsByTagNameNS('*', 'srgbClr')[0].getAttribute('val')).toBe('1F2937')
  const runs = Array.from(cell.getElementsByTagNameNS('*', 'r'), run =>
    [run.getElementsByTagNameNS('*', 't')[0].textContent, run.getElementsByTagNameNS('*', 'srgbClr')[0].getAttribute('val')])
  expect(runs).toEqual([['甲😀', 'FFFFFF'], ['丁戊', 'FFFF00'], ['丙', '00FF00']])
}, 30000)
