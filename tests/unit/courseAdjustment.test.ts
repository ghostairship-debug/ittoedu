// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { courseAdjustmentDraft } from '../../src/renderer/documents/courseAdjustment'
import { captureCourseInstanceSelection, SelectionContextController } from '../../src/renderer/workbench/SelectionContextController'
import { jsonValueSchema } from '../../src/shared/contracts/component-platform/schema'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { setRootContainers } from '../helpers/glxWorkFixture'

it('hands the accepted move and font size of the selected title to the draft without adding an edit', async () => {
  const project = createBlankCourseProjectV10()
  const data = createTextComponentData('海岸来信')
  data.appearance.fontSize = 40
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.title = { id: 'title', name: '标题', definitionId: TEXT_DEFINITION.id, data: jsonValueSchema.parse(data),
    frame: { width: 320, height: 80, transform: [1, 0, 0, 1, 120, 60] } }
  setRootContainers(project, ['cover', 'page', 'target'].map(id => ({ id, kind: 'slide', title: id,
    childIds: id === 'page' ? ['title'] : [], designSize: { width: 1280, height: 720 } })))
  const { first, bridge, api, operations } = await createV10StoreHost(project)
  bridge.selectInstances(first.documentId, ['title'], 'page')
  await bridge.edit([{ type: 'frame.set', instanceId: 'title', frame: { width: 320, height: 80, transform: [1, 0, 0, 1, 96, 60] } }])
  await bridge.edit([{ type: 'data.set', instanceId: 'title', path: ['appearance', 'fontSize'], value: 34 }])
  const { recentAdjustment, snapshot } = bridge.read()
  expect(recentAdjustment).toMatchObject({ instanceId: 'title', surfaceId: 'page' })
  const capture = captureCourseInstanceSelection(snapshot!, 'page', ['title'], '第 2 页 · 标题')
  const text = courseAdjustmentDraft(recentAdjustment!, capture.label)
  expect(text).toContain('第 2 页 · 标题，左移 24 px（X 120 → 96），字号 40 → 34')
  expect(text).toContain('等我确认后再应用')
  expect(text).toContain('同步范围')
  const assistant = new SelectionContextController(api.read), receive = vi.fn()
  assistant.onRequest(receive)
  await assistant.addToDraft(capture)
  await assistant.addToDraft(capture, text)
  expect(receive.mock.calls).toEqual([
    [{ selection: capture, instruction: '', draftOnly: true }],
    [{ selection: capture, instruction: text, draftOnly: true }],
  ])
  expect(operations).toHaveLength(2)
  await bridge.undo()
  expect(bridge.read().recentAdjustment).toBeUndefined()
  await expect(assistant.addToDraft(capture, text)).rejects.toThrow('选中的内容已改变')
  expect(receive).toHaveBeenCalledTimes(2)
  await bridge.redo()
  expect(bridge.read().recentAdjustment).toBeUndefined()
  bridge.dispose()
})
