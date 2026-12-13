import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { deleteSpatialCameraFrameEdit, observeSpatialSource, prepareSpatialSourceEdit } from '../../src/core/course/courseSpatialEdits'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { SpatialPathEditor } from '../../src/renderer/ui/SpatialPathEditor'
import { setRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

afterEach(cleanup)

it.each(['panel', 'source'])('keeps a camera path editable as cameras after its last stop is deleted via %s', async origin => {
  const project = createBlankCourseProjectV10()
  const home = { x: 0, y: 0, zoom: 1 }
  setRootContainers(project, [{ id: 'world', kind: 'spatial', title: '地图', childIds: [], spatial: {
    home, frames: [{ id: 'a', title: '甲', pose: home }, { id: 'b', title: '乙', pose: { ...home, x: 200 } }],
    defaultPathId: 'tour', paths: [
      // The creation panel sends an empty array for the unused world objects.
      { id: 'tour', title: '路线', frameIds: ['a'], instanceIds: [] },
      { id: 'objects', frameIds: [], instanceIds: [] },
    ],
  } }])
  const driver = new CourseV10Driver()
  const session = await DocumentSession.create({ documentId: 'map', epoch: 'one',
    binding: { kind: 'untitled', suggestedName: '地图.glx' },
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } } },
  driver, { async append() {}, async save() { throw new Error('Use the archive driver') } })
  const observed = observeSpatialSource(project, 'world', {})
  const edit = origin === 'panel' ? deleteSpatialCameraFrameEdit(project, 'world', 'a')
    : prepareSpatialSourceEdit(project, 'world', { ...observed.source, stops: observed.source.stops.slice(1) }, observed.refs, {})
  const target = { documentId: 'map', epoch: 'one', actor: 'human' as const }
  expect((await session.execute({ ...target, operationId: 'remove', baseRevision: session.read().revision,
    mutation: { type: 'command', command: captureComponentOperation(project, [edit]) } })).status).toBe('applied')
  const after = session.read()
  expect(after.undoDepth).toBe(1)
  const reopened = driver.load(driver.serialize(after.model))
  if (reopened.kind !== 'course-v10') throw new Error('Expected a course')
  const spatial = testContainerInstance(reopened.project, 'world').container.spatial!
  expect(spatial.defaultPathId).toBe('tour')
  expect(spatial.paths![1]).toEqual({ id: 'objects', frameIds: [], instanceIds: [] })
  const ui = render(<SpatialPathEditor surfaceTitle="地图" frames={spatial.frames} worldInstances={[]}
    paths={spatial.paths!} selectedPathId="tour" relations={[]} onAddPath={vi.fn()} onRenamePath={vi.fn()}
    onUpdatePathStyle={vi.fn()} onReorderPathFrames={vi.fn()} onReorderPathWaypoints={vi.fn()} onDeletePath={vi.fn()}
    onAddRelation={vi.fn()} onUpdateRelationLabel={vi.fn()} onUpdateRelationKind={vi.fn()} onDeleteRelation={vi.fn()} />)
  expect(ui.getByLabelText('路径成员类型')).toHaveValue('frames')
  expect(ui.getByLabelText('添加路径成员')).toHaveTextContent('乙')
  expect((await session.execute({ ...target, operationId: 'undo', baseRevision: after.revision,
    mutation: { type: 'undo' } })).status).toBe('applied')
  const restored = session.read().model
  if (restored.kind !== 'course-v10') throw new Error('Expected a course')
  expect(testContainerInstance(restored.project, 'world').container.spatial)
    .toEqual(testContainerInstance(project, 'world').container.spatial)
})
