// @vitest-environment jsdom
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { replaceTableContentData } from '../../src/components/table/content'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { outputTableHtml } from '../../src/components/table/output'
import { planCourseProductivityEdits } from '../../src/core/course/courseProductivityEdits'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { plainDocumentText } from '../../src/shared/document/content'
import { buildComponentPptx } from '../../src/renderer/export/componentPlatform/pptx'
import { createCourseFromPptx } from '../../src/renderer/project/pptxCourseCreation'
import { pptxImportFixture } from '../fixtures/pptxImport'

const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name))

it('keeps paragraph defaults and local run overrides through table editing and editable PPTX export', async () => {
  const files = unzipSync(pptxImportFixture())
  const run = (text: string) => `<a:r><a:rPr lang="zh-CN"/><a:t>${text}</a:t></a:r>`
  const paragraph = (rgb: string, text: string) => `<a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill></a:defRPr></a:pPr>${run(text)}</a:p>`
  const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Mixed"/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="0" y="0"/><a:ext cx="7620000" cy="4000500"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
    <a:tblPr/><a:tblGrid><a:gridCol w="5715000"/><a:gridCol w="1905000"/></a:tblGrid>
    <a:tr h="2857500"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p/>
      <a:p><a:pPr algn="ctr"><a:defRPr sz="2100" b="1" i="1"><a:solidFill><a:srgbClr val="CC0000"/></a:solidFill><a:latin typeface="Arial"/></a:defRPr></a:pPr>
        ${run('甲😀')}<a:r><a:rPr b="0" i="0" u="sng" strike="sngStrike"><a:solidFill><a:srgbClr val="008800"/></a:solidFill>
        <a:highlight><a:srgbClr val="FFF000"/></a:highlight></a:rPr><a:t>乙</a:t></a:r><a:br/>${run('丙')}</a:p>
      <a:p/><a:p><a:pPr algn="ctr"><a:defRPr sz="1500"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:latin typeface="Georgia"/></a:defRPr></a:pPr>
        ${run('丁')}</a:p><a:p/>
    </a:txBody><a:tcPr anchor="ctr"><a:solidFill><a:srgbClr val="EEEEEE"/></a:solidFill></a:tcPr></a:tc>
    <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${run('一般')}</a:p></a:txBody><a:tcPr/></a:tc></a:tr>
    <a:tr h="1143000"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:lstStyle/>${paragraph('AA1122', '😀')}${paragraph('123456', '锚点')}</a:txBody><a:tcPr/></a:tc>
    <a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/>${paragraph('557799', '补充')}</a:txBody><a:tcPr/></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  const path = 'ppt/slides/slide1.xml'
  files[path] = strToU8(strFromU8(files[path]).replace('</p:spTree>', table + '</p:spTree>'))
  const { project, resources, issues } = await createCourseFromPptx(zipSync(files), 'Mixed')
  const instance = Object.values(project.instances).find(item => item.name === 'Mixed')!
  const data = parseTableData(instance.data)
  const [mixed, plain] = data.rows[0].cells
  const lines = ['', '甲😀乙', '丙', '', '丁', '']
  expect(plainDocumentText(tableCellContent(mixed))).toBe(lines.join('\n'))
  expect(mixed.style).toMatchObject({ horizontalAlign: 'center', verticalAlign: 'middle', fillColor: '#eeeeee' })
  expect(plain.text).toBe('一般')
  expect(plain.content).toBeUndefined()
  const edited = replaceTableContentData(data, { rows: [[lines.join('\n'), '改后'], ['😀\n锚点\n补充', '']] })
  expect(edited.rows[0].cells[0].content).toEqual(mixed.content)
  const view = document.createElement('div')
  view.innerHTML = outputTableHtml(edited)
  const cell = view.querySelector('td')!
  expect(cell.querySelectorAll('br')).toHaveLength(lines.length - 1)
  const segments = Array.from(cell.querySelectorAll<HTMLElement>('span[style]')).filter(span => !span.children.length)
  expect(segments.map(({ textContent, style }) => [textContent, style.color, style.fontSize, style.fontFamily])).toEqual([
    ['甲😀', 'rgb(204, 0, 0)', '28px', 'Arial'], ['乙', 'rgb(0, 136, 0)', '28px', 'Arial'],
    ['丙', 'rgb(204, 0, 0)', '28px', 'Arial'], ['丁', 'rgb(0, 0, 0)', '20px', 'Georgia'],
  ])
  expect(segments[0].style.fontWeight).toBe('700')
  expect(segments[0].style.fontStyle).toBe('italic')
  expect(segments[1].style.textDecorationLine).toBe('underline line-through')
  expect(segments[1].style.backgroundColor).toBe('rgb(255, 240, 0)')
  expect(edited.rows[0].cells[0].text).toBeUndefined()
  expect(issues.filter(issue => issue.type === '表格样式')).toEqual([])
  instance.data = JSON.parse(JSON.stringify(edited))
  const { edits } = planCourseProductivityEdits(project, project.rootIds[0], { kind: 'text', scope: 'page', find: '乙', replacement: '乙改' })
  const changed = applyComponentOperation(project, captureComponentOperation(project, edits), resources)
  const result = await buildComponentPptx(changed, { pageIds: changed.rootIds })
  expect(result.diagnostics.filter(d => d.severity === 'error')).toEqual([])
  const slide = new DOMParser().parseFromString(strFromU8(unzipSync(result.bytes)[path]), 'application/xml')
  const [first, second, merged] = elements(slide, 'tc')
  expect(elements(first, 'p').map(p => elements(p, 't').map(t => t.textContent).join(''))).toEqual(['', '甲😀乙改', '丙', '', '丁', ''])
  expect(elements(second, 't')[0].textContent).toBe('改后')
  expect(merged.getAttribute('gridSpan')).toBe('2')
  expect(elements(merged, 'r').filter(r => elements(r, 't')[0]?.textContent).map(r =>
    [elements(r, 't')[0].textContent, elements(r, 'srgbClr')[0].getAttribute('val')])).toEqual([
    ['😀', 'AA1122'], ['锚点', '123456'], ['补充', '557799'],
  ])
  const styles = elements(first, 'r').filter(r => elements(r, 't')[0]?.textContent).map(r => elements(r, 'rPr')[0])
  expect(styles.map(s => [elements(elements(s, 'solidFill')[0], 'srgbClr')[0].getAttribute('val'), s.getAttribute('sz'), s.getAttribute('b') === '1', s.getAttribute('i') === '1'])).toEqual([
    ['CC0000', '2100', true, true], ['008800', '2100', false, false], ['CC0000', '2100', true, true], ['000000', '1500', false, false],
  ])
  expect(styles[1].getAttribute('u')).toBe('sng')
  expect(styles[1].getAttribute('strike')).toBe('sngStrike')
  expect(elements(elements(styles[1], 'highlight')[0], 'srgbClr')[0].getAttribute('val')).toBe('FFF000')
}, 90_000)
