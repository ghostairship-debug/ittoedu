import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { flowBodyIds } from '../../src/core/components/document/flowDocumentProjection'
import { reparentVisibleLayer } from '../../src/renderer/composition/layerReparent'
import type { CapturedCourseTarget } from '../../src/renderer/documents/CourseV10DocumentBridge'

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren() })

it('keeps a rotated object in place on a scrolled paper without putting it into reading order', () => {
  const project = createBlankCourseProjectV10()
  const root = project.instances[project.rootIds[0]]
  const model = project.instances
  root.childIds = ['reading', 'stamp']
  project.definitions.flow = { id: 'flow', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.container.flow' } }
  project.definitions.text = { id: 'text', role: 'content', implementation: { kind: 'builtin', key: 'guoling.text' } }
  model.reading = { id: 'reading', definitionId: 'flow', childIds: ['intro', 'end'], data: {},
    container: { kind: 'flow', flow: { layout: { readingWidth: 600, wideContentWidth: 600 } } },
    frame: { width: 600, height: 300, transform: [1, 0, 0, 1, 80, 100] } }
  for (const id of ['intro','end']) model[id] = { id, definitionId: 'text', data: {} }
  model.stamp = { id: 'stamp', data: {}, definitionId: 'text',
    frame: { width: 60, height: 40, transform: [0, 1, -1, 0, 300, 200] } }
  const target: CapturedCourseTarget = { documentId: 'doc', epoch: 'e', surfaceId: root.id, project, editingProject: project,
    activeStateId: null, instanceId: null, instanceIds: [], resources: { assets: {}, components: {} } }
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s })
  document.body.innerHTML = `<div class="course-editor-frame" data-document-id="doc"><div data-container-editor-frame>
    <div class="canvas-stage--authoring" style="transform:matrix(0.5,0,0,0.5,0,0)">
      <div data-component-instance="stamp" style="width:60px;height:40px;transform:matrix(0,1,-1,0,300,200)"></div>
      <div data-component-instance="reading" data-component-surface="reading">
        <div data-component-flow-plane="paper-overlay" style="width:600px;height:900px"></div>
      </div>
    </div></div></div>`
  function rect(selector: string, x: number, y: number, width: number, height: number) {
    document.querySelector(selector)!.getBoundingClientRect = () => new DOMRect(x, y, width, height)
  }
  // At 50% zoom and an 80 px logical scroll the paper starts 40 client px
  // above its frame. The rotated stamp's origin is its upper-right corner.
  rect('[data-component-instance="stamp"]', 130, 100, 20, 30)
  rect('[data-component-instance="reading"]', 40, 50, 300, 150)
  rect('[data-component-flow-plane]', 40, 10, 300, 450)
  const into = { kind: 'instance' as const, instanceId: 'reading' }
  const edits = reparentVisibleLayer(target,'stamp',into,2)
  const after = applyComponentOperation(project,captureComponentOperation(project, edits))
  expect(after.instances.stamp.frame?.transform).toEqual([0,1,-1,0,220,180])
  expect(after.instances.stamp.flowPlacement).toEqual({ space:'paper', plane:'overlay' })
  expect(flowBodyIds(after,'reading')).toEqual(['intro','end'])
  root.container!.presentation = { states:[{id:'step',title:'局部状态',overrides:{stamp:{visible:false}}}] }
  expect(() => reparentVisibleLayer(target,'stamp',into,2)).toThrow('演示状态')
})
