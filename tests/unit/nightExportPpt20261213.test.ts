// @vitest-environment jsdom
import { readFileSync, writeFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { beforeAll, expect, it } from 'vitest'
import { createChartData } from '../../src/components/chart/data'
import { defaultShapeData } from '../../src/components/shape/data'
import { createTableData } from '../../src/components/table/data'
import { createTextComponentData } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { buildComponentPptx } from '../../src/renderer/export/componentPlatform/pptx'
import { testContainerInstance } from '../helpers/glxWorkFixture'

let slide: XMLDocument, chart: XMLDocument
const children = (node: Element | XMLDocument, name: string) => Array.from(node.getElementsByTagNameNS('*', name))
const paragraphs = (node: Element) => children(node, 'p').map(p => children(p, 't').map(t => t.textContent).join(''))
const alpha = (node: XMLDocument, rgb: string) => children(node, 'srgbClr')
  .find(c => c.getAttribute('val') === rgb)?.firstElementChild?.getAttribute('val')

beforeAll(async () => {
  const project = createBlankCourseProjectV10()
  const page = testContainerInstance(project, 0)
  const text = createTextComponentData({ inlines: [
    { type: 'text', text: '合计\n1+' }, { type: 'text', text: '2', style: { bold: true } }, { type: 'text', text: '=3' },
  ] })
  Object.assign(text.appearance, { backgroundColor: 'rgba(17,34,51,0.25)', backgroundOpacity: 0.8, cornerRadius: 12,
    borderColor: 'rgba(171,205,239,0.3)', borderOpacity: 0.6, borderWidth: 2 })
  const shape = defaultShapeData()
  Object.assign(shape.style, { fillColor: 'rgba(68,85,102,0.5)', fillOpacity: 0.8, borderColor: '#77889980', borderOpacity: 0.5 })
  const table = createTableData({ rows: 1, columns: 1 })
  const cell = table.rows[0].cells[0]
  table.rows[0].cells[0] = { id: cell.id, columnId: cell.columnId, content: text.content }
  const plot = createChartData()
  plot.style.backgroundColor = 'rgba(21,36,51,0.2)'
  plot.style.backgroundOpacity = 0.5
  const content = { text, shape, table, chart: plot }
  page.childIds = Object.keys(content)
  for (const [i, [key, data]] of Object.entries(content).entries()) {
    project.definitions[key] = { id: key, role: 'content', implementation: { kind: 'builtin', key: 'guoling.' + key } }
    project.instances[key] = { id: key, definitionId: key, data: JSON.parse(JSON.stringify(data)),
      frame: { width: 450, height: 225, transform: [1, 0, 0, 1, 30 + i % 2 * 500, 40 + Math.floor(i / 2) * 270] } }
  }
  const gradient = defaultShapeData()
  gradient.style.fillOpacity = 0.5
  gradient.style.fillGradient = { kind: 'linear', start: [0, 0], end: [1, 0], stops: [
    { offset: 0, color: 'rgba(10,20,30,0.4)', opacity: 0.5 }, { offset: 1, color: '#1234', opacity: 1 },
  ] }
  project.instances.fade = { id: 'fade', definitionId: 'shape', data: gradient,
    frame: { width: 150, height: 150, transform: [1, 0, 0, 1, 1030, 45] } }
  page.childIds.push('fade')
  const result = await buildComponentPptx(project, { pageIds: [page.id] })
  expect(result.diagnostics.filter(d => d.severity === 'error')).toEqual([])
  const file = process.env.PPTX_SAMPLE
  if (file) writeFileSync(file, result.bytes)
  const files = unzipSync(file ? readFileSync(file) : result.bytes)
  const xml = (name: string) => new DOMParser().parseFromString(strFromU8(files[name]), 'application/xml')
  slide = xml('ppt/slides/slide1.xml')
  chart = xml('ppt/charts/chart1.xml')
})

it('keeps a styled number on its authored line in an editable text box', () => {
  expect(paragraphs(children(slide, 'sp')[0])).toEqual(['合计', '1+2=3'])
})
it('keeps the same two lines in an editable table cell', () => {
  expect(paragraphs(children(slide, 'tc')[0])).toEqual(['合计', '1+2=3'])
})
it('combines authored color alpha and paint opacity on editable shapes and text boxes', () => {
  expect([alpha(slide, '445566'), alpha(slide, '778899'), alpha(slide, '112233'), alpha(slide, 'ABCDEF')])
    .toEqual(['40000', '25098', '20000', '18000'])
})
it('preserves chart background alpha', () => {
  expect(alpha(chart, '152433')).toBe('10000')
})
it('uses RGB plus alpha in editable gradient stops', () => {
  const stops = children(slide, 'gs').map(stop => children(stop, 'srgbClr')[0])
  expect(stops.map(c => [c.getAttribute('val'), c.firstElementChild?.getAttribute('val')]))
    .toEqual([['0A141E', '10000'], ['112233', '13333']])
})
it('preserves the 12 px corner radius on a 225 px high text box', () => {
  expect(children(children(slide, 'sp')[0], 'gd')[0]?.getAttribute('fmla')).toBe('val 5333')
})
