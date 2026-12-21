// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { projectFileToolSchemas } from '../../src/core/tools/ProjectFileTools'
import { ordinaryProjectSchemas } from '../../src/core/tools/ordinaryProject'

const model = createGlxModel({ title: '地图', entry: 'spaces/地图.html', files: {
  'spaces/地图.html': Buffer.from('<p>A</p>'), 'spaces/地图 2.html': Buffer.from('<p>B</p>'),
} })
const viewport = { x: 0, y: -10, w: 320, h: 240 }
function example() {
  const session = new ProjectEditSession(modelToProjectData(model))
  session.edit({ operationId: 'create', expectedRevision: 0, operations: [
    { op: 'page.add', page: { title: '地图', id: 'another', path: 'spaces/地图 2.html', width: 1280, height: 720 } },
    { op: 'camera.add', camera: { pageId: 'another', id: 'a', name: '起点', viewport } },
    { op: 'camera.add', camera: { pageId: 'another', id: 'b', name: '终点', viewport: { ...viewport, x: 480 } } },
  ] })
  return session
}

describe('GLX source, page and camera identity', () => {
  it('round trips colliding page titles without aliasing source paths or inventing stops', async () => {
    const data = example().snapshot()
    const restored = modelToProjectData(await readGlxModel(await createGlxBytes(projectDataToGlxModel(data, model))))
    expect(restored).toEqual(data)
    expect(restored.deck.pages.map(page => [page.title, page.path])).toEqual([
      ['地图', 'spaces/地图.html'], ['地图', 'spaces/地图 2.html'],
    ])
    expect(restored.canvas.cameras.map(camera => camera.pageId)).toEqual(['another', 'another'])
  })

  it('keeps camera identity across title changes and ordering and removes just the selected stop', () => {
    const session = example()
    session.edit({ operationId: 'rename', expectedRevision: 1, operations: [
      { op: 'page.update', pageId: 'another', patch: { title: '知识空间' } },
      { op: 'camera.update', cameraId: 'a', patch: { name: '新起点' }, index: 1 },
    ] })
    const changed = session.snapshot()
    expect(changed.canvas.cameras.map(camera => [camera.id, camera.name])).toEqual([['b', '终点'], ['a', '新起点']])
    expect(changed.canvas.cameras[1]).toMatchObject({ pageId: 'another', viewport })
    session.edit({ operationId: 'remove', expectedRevision: 2, operations: [{ op: 'camera.remove', cameraId: 'a' }] })
    expect(session.snapshot().canvas.cameras).toEqual([changed.canvas.cameras[0]])
    expect(session.undo()).toBe(true)
    expect(session.snapshot()).toEqual(changed)
  })

  it('removes page-owned cameras while retaining standalone original sources', () => {
    const session = example()
    const previous = session.snapshot()
    session.edit({ operationId: 'remove', expectedRevision: 1, operations: [{ op: 'page.remove', pageId: 'another' }] })
    const removed = session.snapshot()
    expect(removed.canvas.cameras).toEqual([])
    expect(removed.deck.pages.map(page => page.id)).toEqual(['start'])
    expect(removed.files).toEqual(previous.files)
    expect(session.undo()).toBe(true)
    expect(session.snapshot()).toEqual(previous)
  })

  it('keeps write size and edit count governed by actual carrier support', () => {
    expect(ordinaryProjectSchemas['file.write'].safeParse({ source: 'project', mode: 'create', path: 'spaces/内容.html', content: 'x'.repeat(4_000_001) }).success).toBe(true)
    expect(projectFileToolSchemas['project.edit'].safeParse({
      operationId: 'bulk-51',
      expectedRevision: 0,
      operations: Array.from({ length: 51 }, (_, i) => ({ op: 'page.update', pageId: `p-${i}`, patch: { title: `页 ${i}` } })),
    }).success).toBe(true)
  })
})
