import { expect, it } from 'vitest'
import { openEditor } from '@web-ppt/editor'
import { queryElementLink } from '@web-ppt/edit-core'
import { defaultShapeData } from '../../src/components/shape/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { buildComponentPptx } from '../../src/renderer/export/componentPlatform/pptx'
import { INTERACTIONS_DEFINITION } from '../../src/shared/componentInteractionData'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

it('keeps the click destination on an editable gradient shape when reopening a PPTX', async () => {
  const project = createBlankCourseProjectV10()
  const source = testContainerInstance(project, 0)
  appendRootContainers(project, { id: 'destination', kind: 'slide', title: '答案', childIds: [], designSize: { width: 1280, height: 720 } })
  project.definitions.shape = { id: 'shape', role: 'content', implementation: { kind: 'builtin', key: 'guoling.shape' } }
  project.definitions[INTERACTIONS_DEFINITION.id] = INTERACTIONS_DEFINITION
  const data = defaultShapeData()
  data.style.fillGradient = { kind: 'linear', start: [0, 0], end: [1, 0], stops: [
    { offset: 0, color: '#0066FF', opacity: 1 }, { offset: 1, color: '#00CCFF', opacity: 1 },
  ] }
  project.instances.button = { id: 'button', name: '查看答案', definitionId: 'shape', data,
    frame: { width: 200, height: 80, transform: [1, 0, 0, 1, 70, 60] } }
  project.instances.jump = { id: 'jump', definitionId: INTERACTIONS_DEFINITION.id,
    attachments: [{ instanceId: 'jump', target: { kind: 'instance', instanceId: source.id } }],
    data: { rules: [{ id: 'click', enabled: true, trigger: { type: 'node.click', nodeId: 'button' }, conditions: [],
      actions: [{ id: 'go', start: 'after-previous', delayMs: 0, action: { type: 'scene.go', sceneId: 'destination' } }] }] } }
  source.childIds = ['button', 'jump']

  const result = await buildComponentPptx(project, { pageIds: ['destination', source.id] })
  const deck = await openEditor(result.bytes)
  try {
    const doc = deck.editor.doc
    const [answer, question] = doc.slideOrder
    const [button] = doc.slides[question].children
    expect(queryElementLink(doc, [button]).value).toEqual({ kind: 'slide', slideId: answer })
    expect(result.diagnostics.map(item => item.code)).not.toContain('page-link-omitted')
  } finally { deck.dispose() }
})
