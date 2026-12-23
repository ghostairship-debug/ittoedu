// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { blocksForPage, blockVisibleForReader } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { copyScene, isolateInScene } from '../../src/renderer/glx/glxSceneEdits'
import { inScene } from '../../src/renderer/glx/useGlxScene'

it('仅本步替换可整笔撤销，保存重开后保留显隐、原件内容和同层遮挡顺序', async () => {
  const model = createGlxModel({ title: '步骤', files: { 'card.html': new TextEncoder().encode('<p>原文</p>') } })
  const data = modelToProjectData(model)
  const pageId = data.deck.pages[0].id
  data.canvas.blocks = ['text', 'cover', 'hidden'].map(id => ({
    id, pageId, path: 'card.html', shared: true, initiallyHidden: id === 'hidden',
    frame: { x: 10, y: 20, w: 200, h: 100, z: 1 },
  }))
  data.canvas.states = [{ id: 'first', name: '第一步', pageId, initial: true, sourceIds: ['legacy'] }]
  const second = copyScene(data.canvas.states, data.canvas.states[0])
  expect(second.initial).toBeFalsy()
  expect(second.sourceIds).toBeUndefined()
  data.canvas.states.push(second)
  const session = new ProjectEditSession(data)
  const { id, operations } = isolateInScene(data, second, data.canvas.blocks[0])
  const apply = () => session.edit({ operationId: 'step-' + session.revision, expectedRevision: session.revision, operations })
  apply()
  expect(session.undo()).toBe(true)
  expect(session.snapshot().canvas).toEqual(data.canvas)
  expect(session.snapshot().files['card-copy.html']).toBeUndefined()
  apply()
  const next = session.snapshot()
  const copy = next.canvas.blocks.find(b => b.id === id)!
  next.files[copy.path] = '<p>新文</p>'
  const saved = modelToProjectData(await readGlxModel(await createGlxBytes(projectDataToGlxModel(next, model))))
  const layers = blocksForPage(saved, pageId)
  expect(saved.files['card.html']).toBe('<p>原文</p>')
  expect(saved.files[copy.path]).toBe('<p>新文</p>')
  expect(layers.filter(b => blockVisibleForReader(b)).map(b => b.id)).toEqual(['text', 'cover'])
  for (const state of saved.canvas.states) {
    const ids = state.id === second.id ? [id, 'cover'] : ['text', 'cover']
    expect(layers.filter(b => inScene(state, b)).map(b => b.id)).toEqual(ids)
    expect(layers.filter(b => blockVisibleForReader(b, state)).map(b => b.id)).toEqual(ids)
  }
})
