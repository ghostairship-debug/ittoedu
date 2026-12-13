// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { openEditor } from '@web-ppt/editor'
import { queryElementLink } from '@web-ppt/edit-core'
import { createTableData } from '../../src/components/table/data'
import { createTextComponentData } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { buildComponentPptx } from '../../src/renderer/export/componentPlatform/pptx'
import { INTERACTIONS_DEFINITION } from '../../src/shared/componentInteractionData'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

it.each([false, true])('can edit each exported table and title independently, with grouped links = %s', async grouped => {
  const project = createBlankCourseProjectV10(), page = testContainerInstance(project, 0)
  const ids = ['title', 'subtitle', 'near', 'far']
  page.childIds = ids
  for (const key of ['text', 'table']) project.definitions[key] = { id: key, role: 'content', implementation: { kind: 'builtin', key: 'guoling.' + key } }
  for (const [i, id] of ids.entries()) {
    const data = i < 2 ? createTextComponentData({ inlines: [{ type: 'text', text: id }] }) : createTableData({ rows: 1, columns: 1 })
    if ('rows' in data) data.rows[0].cells[0].text = id
    project.instances[id] = { id, definitionId: i < 2 ? 'text' : 'table', data: JSON.parse(JSON.stringify(data)),
      frame: { width: 360, height: 80, transform: [1, 0, 0, 1, 40, 40 + 120 * i] } }
  }
  if (grouped) {
    appendRootContainers(project, { id: 'next', kind: 'slide', title: '详情', childIds: [], designSize: { width: 1280, height: 720 } })
    project.definitions.group = { id: 'group', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } }
    project.instances.details = { id: 'details', definitionId: 'group', data: {}, childIds: ids.slice(1),
      frame: { width: 450, height: 520, transform: [1, 0, 0, 1, 0, 0] } }
    project.definitions[INTERACTIONS_DEFINITION.id] = INTERACTIONS_DEFINITION
    project.instances.jump = { id: 'jump', definitionId: INTERACTIONS_DEFINITION.id,
      attachments: [{ instanceId: 'jump', target: { kind: 'instance', instanceId: page.id } }],
      data: { rules: [{ id: 'click', enabled: true, trigger: { type: 'node.click', nodeId: 'title' }, conditions: [],
        actions: [{ id: 'go', start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: 'next' } }] }] } }
    page.childIds = ['title', 'details', 'jump']
  }
  const { bytes, diagnostics } = await buildComponentPptx(project)
  expect(diagnostics.filter(d => d.severity === 'error' || d.code === 'page-link-omitted')).toEqual([])
  const read = (source: Uint8Array) => {
    const report = inspectOfficeContent(source, 'pptx')
    if (report.format !== 'pptx') throw Error('Expected PPTX')
    return report.slides[0]
  }
  const { part, partVersion, shapes } = read(bytes)
  const target = (value: string) => ({ slide: 0, part, partVersion,
    shapeId: shapes.find(shape => shape.text === value || shape.cells?.[0]?.[0] === value)!.shapeId })
  const changed = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { ...target('near'), type: 'tableCell', row: 0, column: 0, text: '181' },
    { ...target('title'), type: 'text', text: '校样' },
  ] })
  const saved = read(changed.bytes).shapes
  expect(new Set(saved.map(s => s.shapeId)).size).toBe(saved.length)
  expect(saved.map(s => s.text)).toEqual(expect.arrayContaining(['校样', 'subtitle']))
  expect(saved.filter(s => s.cells).map(s => s.cells![0][0])).toEqual(['181', 'far'])
  if (grouped) {
    const session = await openEditor(changed.bytes)
    try {
      const doc = session.editor.doc, [first, next] = doc.slideOrder
      expect(queryElementLink(doc, [doc.slides[first].children[0]]).value).toEqual({ kind: 'slide', slideId: next })
    } finally { session.dispose() }
  }
})
