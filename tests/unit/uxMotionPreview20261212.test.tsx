import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TEXT_DEFINITION, createTextData } from '../../src/components/text'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { presentNavigationTransition } from '../../src/player/behaviors/navigation/navigationTransition'
import { NavigationTransitionFields } from '../../src/renderer/ui/properties/NavigationTransitionFields'
import { componentClickNavigationEdits, componentClickNavigationView } from '../../src/shared/componentInteractionData'
import type { ComponentNavigationTransition } from '../../src/shared/contracts/component-platform/navigationMotion'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

it('plays the selected slide after a zero-duration transition is re-enabled and saved', async () => {
  let transition: ComponentNavigationTransition = { effect: 'none', durationMs: 0, easing: 'linear', direction: 'right' }
  const view = render(<NavigationTransitionFields transition={transition} onChange={value => { transition = value }} />)
  fireEvent.change(view.getByLabelText('页面转场'), { target: { value: 'slide' } })
  view.unmount()

  const project = createBlankCourseProjectV10()
  appendRootContainers(project, { id: 'next', kind: 'slide', title: '下一页', childIds: [], designSize: { width: 800, height: 600 } })
  project.definitions.text = { ...TEXT_DEFINITION, id: 'text' }
  project.instances.text = { id: 'text', definitionId: 'text', data: JSON.parse(JSON.stringify(createTextData('继续'))),
    frame: { width: 120, height: 60, transform: [1, 0, 0, 1, 20, 20] } }
  const page = testContainerInstance(project, 0)
  page.childIds.push('text')
  const target = { project, surfaceId: page.id, instanceId: 'text', activeStateId: null }
  const edits = componentClickNavigationEdits(target, { type: 'scene.go', sceneId: 'next', transition })
  const driver = new CourseV10Driver()
  const model = driver.apply({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, captureComponentOperation(project, edits))
  const opened = driver.load(driver.serialize(model))
  if (opened.kind !== 'course-v10') throw new Error('Expected a course')
  const saved = componentClickNavigationView({ ...target, project: opened.project }).action!.transition!
  const root = document.createElement('div')
  const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel() {} }))
  Object.defineProperty(root, 'animate', { value: animate })
  await presentNavigationTransition(root, saved, async () => true, new AbortController().signal, { scope: 'container' })
  expect(animate).toHaveBeenCalledTimes(2)
  expect(animate).toHaveBeenLastCalledWith([{ transform: 'translateX(-8%)', opacity: 0 }, { transform: 'translateX(0%)', opacity: 1 }],
    expect.objectContaining({ duration: 120, easing: 'linear' }))
})

it('restores authored track timing when re-enabling custom keyframes', () => {
  const incoming = { keyframes: [{ opacity: 0 }, { opacity: 1 }], timing: { duration: 460, delay: 70 } }
  const change = vi.fn()
  const view = render(<NavigationTransitionFields transition={{ effect: 'none', durationMs: 0, incoming }} onChange={change} />)
  fireEvent.change(view.getByLabelText('页面转场'), { target: { value: 'custom' } })
  view.unmount()
  expect(change).toHaveBeenCalledWith({ effect: undefined, durationMs: undefined, incoming })
})
