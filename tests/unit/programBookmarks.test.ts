// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { inspectProgramRoutes } from '../../src/shared/html/programRoutes'

it('keeps ordered repeat visits to the same original through undo and GLX reopen without copying its discovered routes', async () => {
  const script = `<script>
    const items = [{id:'a',title:'起点'}, {id:'b',title:'终点'}]
    let at=0
    const current=()=>items[at], next=()=>{at=(at+1)%items.length}
  </script>`
  const model = createGlxModel({ title: '旅程', files: {
    'map.html': Buffer.from('<main>旅程</main>'), 'story.html': Buffer.from(script), 'trial.html': Buffer.from('<p>试算</p>'),
  } })
  const session = new ProjectEditSession(modelToProjectData(model))
  const blocks = ['story', 'trial'].map((id, index) => ({
    id, pageId: 'start', path: id + '.html', frame: { x: index * 640, y: 0, w: 640, h: 360, z: 1 },
  }))
  const cameras = [
    { id: 'intro', name: '引言', pageId: 'start', blockId: 'story' },
    { id: 'trial-view', name: '试算', pageId: 'start', blockId: 'trial' },
    { id: 'recap', name: '回顾', pageId: 'start', blockId: 'story' },
  ]
  session.edit({ operationId: 'set', expectedRevision: 0, operations: [
    ...blocks.map(block => ({ op: 'block.place' as const, block })),
    ...cameras.map(camera => ({ op: 'camera.add' as const, camera })),
  ] })
  session.edit({ operationId: 'reorder', expectedRevision: 1, operations: [
    { op: 'camera.update', cameraId: 'trial-view', index: 0, patch: {} },
  ] })
  session.edit({ operationId: 'clear', expectedRevision: 2, operations:
    cameras.map(camera => ({ op: 'camera.remove' as const, cameraId: camera.id })) })
  expect(session.snapshot().canvas.cameras).toEqual([])
  expect(session.undoDepth).toBe(3)
  expect(session.undo()).toBe(true)
  const bytes = await createGlxBytes(projectDataToGlxModel(session.snapshot(), model))
  const data = modelToProjectData(await readGlxModel(bytes))
  expect(data.canvas.cameras).toEqual([cameras[1], cameras[0], cameras[2]])
  expect(data.files['story.html']).toBe(script)
  expect(inspectProgramRoutes(script)?.pages.map(item => item.title)).toEqual(['起点', '终点'])
})
