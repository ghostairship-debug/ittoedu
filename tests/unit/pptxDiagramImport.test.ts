// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { expandPptxDiagram } from '../../src/renderer/project/pptxDiagramImport'
import { inspectPptxCourse } from '../../src/renderer/project/pptxCourseCreation'
import { openPptxPackage, xmlAll, xmlFirst } from '../../src/renderer/project/pptxPackage'
import { pptxGlx } from '../helpers/pptxGlx'
import { pptxDiagramFixture } from '../fixtures/pptxDiagram'

const path = 'ppt/slides/slide1.xml'
it.each(['process1', 'orgChart1', 'cycle2'] as const)('preserves %s nodes, text frames, colors and cached connections in the Office source', async kind => {
  const bytes = await pptxGlx(pptxDiagramFixture(kind))
  const pkg = openPptxPackage(bytes)
  const graphic = xmlFirst(pkg.xml(path), 'graphicFrame')!
  const group = expandPptxDiagram(graphic, pkg, path)!.object
  const items = xmlAll(group, 'sp')
  expect(items).toHaveLength(kind === 'cycle2' ? 9 : 8)
  const texts = items.filter(item => xmlFirst(item, 't'))
  expect(texts.map(item => xmlAll(item, 't').map(node => node.textContent).join(''))).toEqual(['开始', '观察', '解释'])
  for (const item of texts) {
    expect(xmlAll(item, 'srgbClr').some(el => el.getAttribute('val')?.toUpperCase() === 'FFFFFF')).toBe(true)
    expect(xmlFirst(item, 'ext')?.getAttribute('cx')).toBe('1300000')
  }
  expect(items.filter(item => xmlFirst(item, 'custGeom'))).toHaveLength(kind === 'cycle2' ? 3 : 2)
  expect((await inspectPptxCourse(bytes)).issues).toEqual([])
})

it.each(['stale', 'unsupportedChild', 'unsupportedLayout', 'external', 'missingConnection'] as const)('reports %s while preserving unrelated content and the original diagram', async key => {
  const bytes = await pptxGlx(pptxDiagramFixture('orgChart1', { [key]: true }))
  const slide = openPptxPackage(bytes).xml(path)
  expect(xmlAll(slide, 'sp')).toHaveLength(2)
  expect(xmlFirst(slide, 'relIds')).toBeDefined()
  expect((await inspectPptxCourse(bytes)).issues.some(issue => issue.type === 'SmartArt')).toBe(true)
})
