import { expect, it } from 'vitest'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { surfaceSettingsEdits } from '../../src/core/course/courseSemanticEdits'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { appendRootContainers } from '../helpers/glxWorkFixture'

it('does not shrink shared objects again when reapplying a resize that excludes the current slide', () => {
  const project = createBlankCourseProjectV10()
  const current = project.rootIds[0]!
  project.instances[current]!.container!.designSize = { width: 1600, height: 900 }
  appendRootContainers(project, { id: 'second', kind: 'slide', title: '第二页', childIds: ['local'], designSize: { width: 1280, height: 720 } })
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  for (const id of ['local', 'shared']) {
    project.instances[id] = { id, definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData(id))),
      frame: { transform: [1, 0, 0, 1, 20, 30], width: 200, height: 100 } }
  }
  project.global.underlay.push('shared')
  const resize = { designSize: { width: 640, height: 360 }, mode: 'contain' as const, surfaceIds: ['second'], includeGlobal: true }
  const edits = surfaceSettingsEdits(project, current, { resize })
  const result = applyComponentOperation(project, captureComponentOperation(project, edits))
  expect(result.instances.local!.frame?.transform).toEqual([.5, 0, 0, .5, 10, 15])
  expect(result.instances.shared!.frame?.transform).toEqual([.4, 0, 0, .4, 8, 12])
  expect(surfaceSettingsEdits(result, current, { resize })).toEqual([])
})
