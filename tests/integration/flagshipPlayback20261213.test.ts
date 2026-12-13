// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createInteractionComponentPackage, normalizeInteractionInput } from '../../src/core/course/interactionComponentFactory'
import { pagePlaybackChecks } from '../../src/core/projectFiles/componentPlatform/pagePlaybackChecks'
import { pageDraftRevealEdits } from '../../src/main/workbench/contentApply/application/pageDraftReveals'
import { componentSurface } from '../../src/shared/contracts/component-platform/project'
import { parsePresentationScriptPages } from '../../src/shared/html/presentationScriptPages'

function editorialSlide() {
  const project = createBlankCourseProjectV10()
  const surfaceId = project.rootIds[0]!, slide = project.instances[surfaceId]!
  const target = { surfaceId, path: 'pages/editor.json' }
  const button = '<button data-guoling-nav="step.next">读来电</button>'
  const lines = [
    '<p aria-label="近湾" data-guoling-reveal="第一封">90% → 95%</p>',
    '<p aria-label="外岛" data-guoling-reveal="第二封">50% → 60%</p>',
  ]
  const { pages } = parsePresentationScriptPages(['## 分线来电', '```html', ...lines, button, '```'].join('\n'))
  project.definitions.web = { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } }
  project.instances.next = { id: 'next', definitionId: 'web', data: { html: button } }
  const messages = ['近湾', '外岛'].map((name, index) => ({
    id: name, name, definitionId: 'web', data: { html: lines[index]! },
  }))
  for (const message of messages) project.instances[message.id] = message
  slide.childIds = ['next', ...messages.map(message => message.id)]
  let step = 0
  const [edit] = pageDraftRevealEdits(componentSurface(project, surfaceId), messages, pages[0]!.reveals!, () => 'step-' + ++step, [])
  if (edit?.type !== 'surface.presentation.set' || !edit.presentation) throw new Error('Missing message states')
  slide.container!.presentation = edit.presentation
  return { project, surfaceId, slide, target }
}

it('checks both initial choice explanations without expecting a page turn on the first reveal', () => {
  const { project, surfaceId, slide, target } = editorialSlide()
  const choice = createInteractionComponentPackage(normalizeInteractionInput('choice', {
    prompt: '仅凭全港合计，能断定两线都变慢了吗？',
    options: [{ text: '能' }, { text: '不能', correct: true }],
    feedback: { failure: '再查两线数据', success: '还要看分线来电' },
  }))
  Object.assign(project.definitions, choice.definitions)
  Object.assign(project.instances, choice.example.instances)
  slide.childIds!.push(...choice.example.rootIds)
  project.instances.end = { ...slide, id: 'end', childIds: [], container: { kind: 'slide' } }
  project.rootIds.push('end')
  const checks = pagePlaybackChecks(project, [target])
  expect(checks.choice.available && checks.choice.input.steps).toMatchObject([
    { target: { label: 'A. 能' }, expect: { label: '再查两线数据', role: 'status' } },
    { target: { label: 'B. 不能' }, expect: { label: '还要看分线来电', role: 'status' } },
  ])
  expect(checks.reveal.available && checks.reveal.input.steps).toMatchObject([
    { expect: { locationId: surfaceId, stateId: 'step-1' } },
    { expect: { locationId: surfaceId, stateId: 'step-2' } },
    { expect: { locationId: 'end' } },
  ])
})

it('checks every authored reveal on the last slide and stops there', () => {
  const { project, surfaceId, target } = editorialSlide()
  const { reveal } = pagePlaybackChecks(project, [target])
  expect(reveal).toMatchObject({ mode: 'reveal', available: true, input: { steps: [
    { target: { label: '读来电' }, expect: { locationId: surfaceId, stateId: 'step-1' } },
    { target: { label: '读来电' }, expect: { locationId: surfaceId, stateId: 'step-2' } },
  ] } })
})
