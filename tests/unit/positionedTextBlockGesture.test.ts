// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it } from 'vitest'
import { createDomAuthoring } from '../../src/components/web/authoringDom'
import { authorSpotEdits, authorSpotGeometryEdits } from '../../src/core/components/authoring/componentAuthorEdits'
import { prepareBuiltinComponentSources } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { authorSpotGeometryFromFrame } from '../../src/renderer/componentPlatform/surfaces/slide/freeTransformGesture'
import { componentAuthorGeometryObservationSchema } from '../../src/shared/contracts/component-platform/schema'
import type { ComponentAuthorGeometry, ComponentAuthorRecord, ComponentAuthorSpot } from '../../src/shared/contracts/component-platform/runtime'

beforeAll(() => prepareBuiltinComponentSources(['guoling.html-program']))
afterEach(() => document.body.replaceChildren())

const body = '<div style="position:absolute;display:block;left:9%;bottom:15%;transform:rotate(-7deg)">第一行<br>第二行<br><span>署名</span></div>'
function fixture(content = body) {
  document.body.innerHTML = '<main><style>br,span {display:inline;position:static;float:none}</style>' + content + '</main>'
  const main = document.querySelector('main')!, box = main.querySelector('div')!, signature = box.querySelector('span')!
  Object.defineProperties(main, { clientWidth: { value: 800 }, clientHeight: { value: 400 } })
  Object.defineProperty(box, 'offsetParent', { value: main })
  const records: Record<string, ComponentAuthorRecord> = {}
  const adapter = createDomAuthoring(main, { records: () => records })
  const first = adapter.describe(box.firstChild!)!, second = adapter.describe(box.childNodes[2]!)!, last = adapter.describe(signature.firstChild!)!
  return { main, box, signature, records, adapter, first, second, last }
}

it('uses one positioned frame from body and signature, preserving a local text edit and the authored rotation', () => {
  const { box, signature, records, adapter, first, second, last } = fixture()
  try {
    const project = createBlankProgramProject(), instanceId = project.rootIds[0]!
    project.instances[instanceId]!.data = { html: body }
    const spot = (field: typeof first, author: ComponentAuthorGeometry = {}): ComponentAuthorSpot => {
      const start = body.indexOf(field.initialValue)
      const geometry = componentAuthorGeometryObservationSchema.parse({
        textBlock: { authorKey: first.authorKey, binding: first.record.binding, width: 800, height: 400 },
        frame: { width: 140, height: 90, transform: [1, 0, 0, 1, 0, 0] }, parentToInstance: [1, 0, 0, 1, 0, 0],
        author, boxInsets: { width: 0, height: 0 },
      })
      return { id: field.authorKey, instanceId, mountGeneration: 1, kind: 'text', initialValue: field.initialValue,
        authorKey: field.authorKey, geometry, localBounds: geometry.frame, binding: field.record.binding, bindingStatus: field.bindingStatus,
        sourceRegion: { kind: 'data', path: ['html'], start, end: start + field.initialValue.length, encoding: 'html-text' } }
    }
    const move = (s: ComponentAuthorSpot) => authorSpotGeometryFromFrame(s.geometry!,
      { ...s.geometry!.frame, transform: [1, 0, 0, 1, 80, 40] }, 'drag', 'text')
    const delta = move(spot(last))
    expect(delta).toEqual({ textBlock: true, fractionX: .1, fractionY: .1 })
    adapter.previewGeometry(last.authorKey, delta)
    expect(box.style.translate).toContain('80px')
    expect(signature.style.translate).toBe('')
    adapter.previewGeometry(last.authorKey, null)
    expect(box.style.translate).toBe('')
    const moved = applyComponentOperation(project, captureComponentOperation(project, authorSpotGeometryEdits(project, spot(last), delta)))
    Object.assign(records, moved.instances[instanceId]!.authoring!.records)
    adapter.refresh()
    expect(box.style.translate).toContain('80px')
    const renamed = applyComponentOperation(moved, captureComponentOperation(moved, authorSpotEdits(moved, spot(second, delta),
      '改第二行', { assets: {}, components: {} })))
    const next = spot(second, delta), again = move(next)
    adapter.previewGeometry(second.authorKey, again)
    expect(box.style.translate).toContain('160px')
    const updated = applyComponentOperation(renamed, captureComponentOperation(renamed, authorSpotGeometryEdits(renamed, next, again)))
    const driver = new CourseV10Driver()
    const cold = driver.load(driver.serialize({ kind: 'course-v10', project: updated, resources: { components: {}, assets: {} } }))
    if (cold.kind !== 'course-v10') throw new Error('Expected GLX')
    const instance = cold.project.instances[instanceId]!
    expect(instance.data).toEqual({ html: body.replace('第二行', '改第二行') })
    expect(Object.keys(instance.authoring!.records!)).toEqual([first.authorKey])
    Object.assign(records, instance.authoring!.records)
    adapter.previewGeometry(second.authorKey, null)
    expect(box.style.translate).toContain('160px')
    expect(box.style.transform).toBe('rotate(-7deg)')
    expect(() => authorSpotGeometryEdits(updated, spot(last, delta), again)).toThrow(/几何/)
  } finally { adapter.dispose() }
})

it.each([body + body, body.replace('</div>', '<button>操作</button></div>'),
  body.replace('<span>', '<span style="position:absolute">'), body.replace('position:absolute', 'position:relative')])
('does not broaden a gesture to an ambiguous or independently laid-out block %#', source => {
  const { box, signature, adapter, last } = fixture(source)
  try {
    adapter.previewGeometry(last.authorKey, { textBlock: true, translateX: 36 })
    expect(box.style.translate).toBe('')
    expect(signature.style.translate).toBe('')
  } finally { adapter.dispose() }
})
