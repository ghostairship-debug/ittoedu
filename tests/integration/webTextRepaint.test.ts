// @vitest-environment node
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { inspectCourseTemplateFields } from '../../src/core/course/courseProductivityEdits'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { applyProductivityPreview, createTextReplacePreview } from '../../src/renderer/authoring/productivity'

function replace(html: string, matches: number) {
  const project = createBlankCourseProjectV10(), surfaceId = project.rootIds[0]!
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances[surfaceId]!.childIds = ['web']
  project.instances.web = { id: 'web', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html } }
  const context = { document: project, target: { documentId: 'doc', epoch: 'current', project, editingProject: project,
    resources: { assets: {}, components: {} }, surfaceId, activeStateId: null, instanceIds: [], instanceId: null } }
  const preview = createTextReplacePreview(context, { scope: 'course', find: '原文', replacement: '新文' })
  expect(preview.items).toHaveLength(matches)
  const result = applyProductivityPreview(context, preview, preview.items.map(item => item.id))
  if (!result.ok || !result.step) throw Error(result.ok ? 'No edit' : result.reason)
  const { type, edits, expected } = result.step
  const next = applyComponentOperation(project, { type, edits, expected })
  expect(inspectCourseTemplateFields(next).filter(field => field.original === '新文')).toHaveLength(matches)
  return next.instances.web!
}

it('writes static HTML when an unrelated function receives an ID and only mutates a detached object', () => {
  const script = `<script>
    function detached(id) { return {} }
    detached('x').textContent = 'Other'
    const local = detached('y')
    local.innerText = '原文'
    function paint(document) { document.getElementById('y').textContent = 'Other' }
    paint({ getElementById: detached })
  </script>`
  const owner = replace('<p id="x">原文</p><p id="y">原文</p>' + script, 2)
  expect(owner.data).toEqual({ html: '<p id="x">新文</p><p id="y">新文</p>' + script })
  expect(owner.authoring?.records).toBeUndefined()
})

it('follows the returned DOM lookup, including its real argument and lexical binding', () => {
  const script = `<script>
    const get = (ignored, key) => document.getElementById(key)
    const label = get('a', 'b')
    label.textContent = active ? '原文' : '其他'
    function local(label) { label.innerText = '独立' }
    local({})
    function bySelector(selector) { const label = document.querySelector(selector); return label }
    bySelector('#c').textContent = '原文'
  </script>`
  const owner = replace('<p id="a">原文</p><p id="b">原文</p><p id="c">原文</p>' + script, 3)
  expect(owner.data).toEqual({ html: '<p id="a">新文</p><p id="b">原文</p><p id="c">原文</p>' + script })
  const records = Object.values(owner.authoring!.records!)
  expect(records.map(record => record.binding.path.at(-1)?.attributes?.id).sort()).toEqual(['b', 'c'])
  expect(records.every(record => record.binding.baseline === '原文' && record.overrides.text === '新文')).toBe(true)
})
