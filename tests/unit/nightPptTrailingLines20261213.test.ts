// @vitest-environment jsdom
import { strFromU8, unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import { createTableData } from '../../src/components/table/data'
import { createTextComponentData } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { buildComponentPptx } from '../../src/renderer/export/componentPlatform/pptx'
import { testContainerInstance } from '../helpers/glxWorkFixture'

it('exports trailing and consecutive blank lines as editable paragraphs in single-style text and table cells', async () => {
  const project = createBlankCourseProjectV10(), page = testContainerInstance(project, 0)
  const text = createTextComponentData({ inlines: [{ type: 'text', text: '请作答\n' }] })
  const table = createTableData({ rows: 1, columns: 1 })
  table.rows[0].cells[0].text = '甲\r\n\r\n乙\r\n\r\n'
  page.childIds = ['text', 'table']
  for (const [id, data] of Object.entries({ text, table })) {
    project.definitions[id] = { id, role: 'content', implementation: { kind: 'builtin', key: 'guoling.' + id } }
    project.instances[id] = { id, definitionId: id, data: JSON.parse(JSON.stringify(data)),
      frame: { width: 450, height: 220, transform: [1, 0, 0, 1, 40, id === 'text' ? 40 : 300] } }
  }
  const result = await buildComponentPptx(project, { pageIds: [page.id] })
  expect(result.diagnostics.filter(d => d.severity === 'error')).toEqual([])
  const xml = strFromU8(unzipSync(result.bytes)['ppt/slides/slide1.xml'])
  const slide = new DOMParser().parseFromString(xml, 'application/xml')
  const paragraphs = (object: string) => Array.from(slide.getElementsByTagNameNS('*', object)[0].getElementsByTagNameNS('*', 'p'),
    p => Array.from(p.getElementsByTagNameNS('*', 't'), t => t.textContent).join(''))
  expect({ text: paragraphs('sp'), cell: paragraphs('tc') }).toEqual({ text: ['请作答', ''], cell: ['甲', '', '乙', '', ''] })
})
