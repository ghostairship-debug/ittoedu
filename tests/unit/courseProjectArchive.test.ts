// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { parse } from '@web-ppt/core'
import { inspectPptxCourse } from '../../src/renderer/project/pptxCourseCreation'
import { openPptxPackage, xmlAll, xmlFirst } from '../../src/renderer/project/pptxPackage'
import { inspectOfficeContent, applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { pptxGlx } from '../helpers/pptxGlx'
import { pptxImportFixture, pptxInheritanceFixture, pptxCommonMappingFixture, pptxEditableChartsFixture } from '../fixtures/pptxImport'

const slide1 = 'ppt/slides/slide1.xml'
function inspect(bytes: Uint8Array) {
  const data = inspectOfficeContent(bytes, 'pptx')
  if (data.format !== 'pptx') throw new Error('需要演示文稿')
  return data.slides
}

it('keeps editable charts and workbooks through archival and pinpoints corrupt caches without dropping a slide', async () => {
  const bytes = await pptxGlx(await pptxEditableChartsFixture())
  expect((await inspectPptxCourse(bytes)).issues).toEqual([])
  const slides = inspect(bytes)
  expect(slides).toHaveLength(4)
  const xml = openPptxPackage(bytes)
  for (const [index, slide] of slides.entries()) {
    const chart = slide.shapes.find(s => s.chart)!.chart!
    const source = xml.xml(chart.part)
    expect(chart.embeddedWorkbook).toBeTruthy()
    expect(chart.series[0].values.map(p => p.value)).toEqual([12, 18, 24])
    expect(chart.series[0].categories).toEqual(['甲班', '乙班', '丙班'])
    expect(xmlFirst(source, ['barChart', 'lineChart', 'pieChart', 'doughnutChart'][index])).toBeDefined()
    expect(xmlFirst(source, 'title')?.textContent).toContain('阅读调查')
    expect(xmlFirst(source, 'legendPos')?.getAttribute('val')).toBe('b')
  }
  const files = unzipSync(bytes), chartPath = 'ppt/charts/chart1.xml', initial = strFromU8(files[chartPath])
  files[chartPath] = strToU8(initial.replace('<c:v>18</c:v>', '<c:v>99</c:v>'))
  const damaged = await pptxGlx(zipSync(files))
  expect((await inspectPptxCourse(damaged)).issues).toMatchObject([{ page: 1, message: expect.stringContaining('工作簿冲突') }])
  const slide = inspect(damaged)[0], shape = slide.shapes.find(s => s.chart)!, chart = shape.chart!
  expect(chart.series[0].values[1].value).toBe(99)
  const repaired = await applyOfficeContent(damaged, { format: 'pptx', operation: 'edit', edits: [
    { type: 'chartRefresh', slide: 0, shapeId: shape.shapeId, part: slide.part, partVersion: slide.partVersion,
      chartPart: chart.part, chartVersion: chart.partVersion },
  ] })
  const refreshed = inspect(await pptxGlx(repaired.bytes))
  expect(refreshed[0].shapes.find(s => s.chart)!.chart!.series[0].values[1].value).toBe(18)
  files[chartPath] = strToU8(initial.replace('<c:pt idx="1"><c:v>18</c:v></c:pt>', ''))
  const missing = await inspectPptxCourse(zipSync(files))
  expect(missing.issues).toMatchObject([{ page: 1, message: expect.stringContaining('缓存不完整') }])
})

it('preserves grouped frame and no-wrap auto-fit together with the inherited typography and paragraph alignment', async () => {
  const files = unzipSync(pptxCommonMappingFixture())
  files['ppt/slides/slide1.xml'] = strToU8(strFromU8(files['ppt/slides/slide1.xml']!).replace(/<p:sp>[\s\S]*?<\/p:sp>/g, object => object.includes('小文字框') ? object.replace('<a:bodyPr/>', '<a:bodyPr wrap="none"><a:spAutoFit/></a:bodyPr>').replace('<a:t>小尺寸</a:t>', '<a:t>写出三次传球的所有可能结果（即传球的方式）；</a:t>') : object))
  const bytes = await pptxGlx(zipSync(files))
  const pkg = openPptxPackage(bytes), slide = pkg.xml(slide1)
  const group = xmlFirst(slide, 'grpSp')!
  expect(xmlFirst(group, 't')?.textContent).toEqual('树状图')
  expect(xmlFirst(group, 'prstDash')?.getAttribute('val')).toEqual('sysDash')
  expect(xmlFirst(slide, 'spAutoFit')?.parentElement?.getAttribute('wrap')).toBe('none')
  expect(xmlAll(slide, 'pPr').some(t => t.getAttribute('algn') === 'just')).toBe(true)
  expect(xmlAll(slide, 'prstGeom').map(t => t.getAttribute('prst'))).toContain('flowChartProcess')
  const master = pkg.xml('ppt/slideMasters/slideMaster1.xml')
  expect(xmlFirst(master, 'latin')?.getAttribute('typeface')).toEqual('Arial')
  expect(inspect(bytes)[0].shapes.some(s => s.text.includes('写出三次传球的所有可能结果'))).toBe(true)
})

it('preserves shared master identity, scoped layouts and native table text across a four-page cold reopen', async () => {
  const bytes = await pptxGlx(await pptxInheritanceFixture())
  const pkg = openPptxPackage(bytes)
  const layouts = inspect(bytes).map(s => pkg.relationships(s.part).find(r => r.type.endsWith('/slideLayout'))!.target)
  expect(layouts).toHaveLength(4)
  expect(layouts[0]).toBe(layouts[2])
  expect(layouts[2]).toBe(layouts[3])
  expect(layouts[0]).not.toBe(layouts[1])
  const masters = layouts.map(l => pkg.relationships(l).find(r => r.type.endsWith('/slideMaster'))!.target)
  expect(new Set(masters).size).toBe(2)
  const projection = await projectEmbeddedOffice({ id: 'deck', format: 'pptx', bytes })
  const paragraphs = projection.fieldInfo!.paragraphs.filter(item => item.slide === 0)
  const title = paragraphs.find(item => item.text === '第1页标题')!
  const cell = paragraphs.find(item => item.text === '分数')!
  expect(cell.shapeId).toEqual(title.shapeId)
  expect(cell.id).not.toBe(title.id)
  const bound = await projectEmbeddedOffice({ id: 'deck', format: 'pptx', bytes, fieldEdit: {
    type: 'bind', id: 'cell', paragraphId: cell.id, start: 0, text: '分数', value: '新值',
  } })
  expect(bound.fieldInfo?.fields).toMatchObject([{ paragraphId: cell.id, value: '新值' }])
  expect(bound.fieldInfo?.paragraphs.find(p => p.id === title.id)?.text).toBe('第1页标题')
  const deck = await parse(bytes, { edit: true })
  try {
    const table = deck.slides[0].elements.find(t => t.kind === 'table')!
    expect(table.rows).toHaveLength(2)
    expect(table.rows[1].cells[1].text?.paragraphs[0].runs[0].text).toContain('平均分成两份')
  } finally { deck.dispose?.() }
  const files = unzipSync(bytes)
  files[slide1] = strToU8(strFromU8(files[slide1]).replace('<a:tc>', '<a:tc gridSpan="2">'))
  expect((await inspectPptxCourse(zipSync(files))).issues).toMatchObject([{ type: '合并表格', page: 1 }])
})

it('keeps the native crop, arrow ends and adjusted elbow geometry intact after archiving', async () => {
  const files = unzipSync(pptxImportFixture({ image: true }))
  files['ppt/slides/slide1.xml'] = strToU8(strFromU8(files['ppt/slides/slide1.xml']!).replace('<a:stretch>', '<a:srcRect l="10000" t="20000" r="15000" b="5000"/><a:stretch>'))
  const connector = '<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="8" name="折线箭头"/></p:nvCxnSpPr><p:spPr><a:xfrm flipH="true"><a:off x="952500" y="952500"/><a:ext cx="3810000" cy="1905000"/></a:xfrm><a:prstGeom prst="bentConnector3"><a:avLst><a:gd name="adj1" fmla="val 25000"/></a:avLst></a:prstGeom><a:ln w="19050"><a:solidFill><a:srgbClr val="2563EB"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>'
  files['ppt/slides/slide1.xml'] = strToU8(strFromU8(files['ppt/slides/slide1.xml']!).replace('</p:spTree>', connector + '</p:spTree>'))
  const slide = openPptxPackage(await pptxGlx(zipSync(files))).xml(slide1)
  const rect = xmlFirst(slide, 'srcRect')!
  expect(['l', 't', 'r', 'b'].map(key => rect.getAttribute(key))).toEqual(['10000', '20000', '15000', '5000'])
  const elbow = xmlFirst(slide, 'cxnSp')!
  expect(xmlFirst(elbow, 'xfrm')?.getAttribute('flipH')).toBe('true')
  expect(xmlFirst(elbow, 'gd')?.getAttribute('fmla')).toBe('val 25000')
  expect(xmlFirst(elbow, 'tailEnd')?.getAttribute('type')).toBe('triangle')
})

it('reports missing equations and images on their actual pages without flattening or discarding intact shapes', async () => {
  const files = unzipSync(pptxImportFixture({ unsupported: true }))
  files['ppt/slides/slide1.xml'] = strToU8(strFromU8(files['ppt/slides/slide1.xml']!).replace('<p:graphicFrame/>', '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="公式1"/></p:nvGraphicFramePr><a:graphic><a:graphicData><p:oleObj progId="Equation.3"/></a:graphicData></a:graphic></p:graphicFrame>'))
  const issue = await inspectPptxCourse(zipSync(files))
  expect(issue.issues).toMatchObject([{ type: '旧版公式（OLE）', page: 1, message: expect.stringContaining('关系缺失') }])
  const broken = unzipSync(pptxImportFixture({ image: true }))
  delete broken['ppt/media/image.png']
  const root = 'ppt/presentation.xml'
  broken[root] = strToU8(strFromU8(broken[root]).replace('<p:sldId id="256"', '<p:sldId id="257" r:id="missing"/><p:sldId id="256"'))
  const damaged = await pptxGlx(zipSync(broken))
  expect((await inspectPptxCourse(damaged)).issues).toMatchObject([{ page: 1, type: '幻灯片' }, { page: 2, type: '图片' }])
  expect(xmlAll(openPptxPackage(damaged).xml(slide1), 'sp')).toHaveLength(2)
  const actual = await projectEmbeddedOffice({ id: 'partial', format: 'pptx', bytes: damaged })
  expect(actual.inspection).toMatchObject({ missingSlides: [1], slides: [{ index: 0, sourceIndex: 1, part: slide1 }] })
  const edit = { slide: 0, shapeId: '2', text: '修订' }
  await expect(applyOfficeContent(damaged, { operation: 'edit', format: 'pptx', edits: [edit] })).rejects.toThrow('原页部件')
  const changed = await applyOfficeContent(damaged, { operation: 'edit', format: 'pptx', edits: [{ ...edit, part: slide1 }] })
  const saved = await pptxGlx(changed.bytes)
  expect(inspect(saved)[0].shapes[0].text).toBe('修订')
  expect((await inspectPptxCourse(saved)).issues[0]).toMatchObject({ page: 1, type: '幻灯片' })
})

it('rejects unreadable packages and keeps highly compressible native data', async () => {
  await expect(inspectPptxCourse(new Uint8Array())).rejects.toThrow()
  await expect(inspectPptxCourse(pptxImportFixture({ brokenRelationship: true }))).rejects.toThrow()
  const compressed = unzipSync(pptxImportFixture())
  compressed['ppt/unused.xml'] = new Uint8Array(2_000_000)
  const reopened = openPptxPackage(await pptxGlx(zipSync(compressed)))
  expect(reopened.files['ppt/unused.xml']).toHaveLength(2_000_000)
})
