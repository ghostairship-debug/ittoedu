// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { blocksForPage, blockVisibleForReader } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { copyScene, duplicateScene, isolateInScene, restoreSceneDifferences, sceneDifferences } from '../../src/renderer/glx/glxSceneEdits'
import { inScene } from '../../src/renderer/glx/useGlxScene'

it('复制本步媒体时保留二进制引用，各步播放设置、位置和背景可分别恢复', () => {
  const data = modelToProjectData(createGlxModel({ title: '媒体步骤' }))
  const pageId = data.deck.pages[0].id
  data.manifest.media = ['guide.mp4']
  const original = { id: 'film', pageId, path: 'guide.mp4', shared: true,
    frame: { x: 20, y: 22, w: 400, h: 300, z: 1 } }
  const step = { id: 'step', name: '放映', pageId, background: { color: '#AACCEE' } }
  data.canvas.blocks = [original]
  data.canvas.states = [step]
  const session = new ProjectEditSession(data)
  const { id, operations } = isolateInScene(data, step, original)
  operations.push({ op: 'block.move', blockId: id, x: 42, y: 22 }, { op: 'block.trim', blockId: id, clip: { start: 5 } })
  session.edit({ operationId: 'isolate', expectedRevision: session.revision, operations })
  const current = session.snapshot()
  expect(current.canvas.blocks[0].clip).toBeUndefined()
  expect(current.canvas.blocks[1]).toMatchObject({ path: original.path, clip: { start: 5 } })
  const duplicate = duplicateScene(current, current.canvas.states[0])
  expect(duplicate.next.background).toEqual(step.background)
  session.edit({ operationId: 'copy', expectedRevision: session.revision, operations: duplicate.operations })
  const copied = session.snapshot()
  const rows = sceneDifferences(copied, copied.canvas.states[1])
  expect(rows[0].label).toContain('位置、播放设置')
  const reset = restoreSceneDifferences(copied, copied.canvas.states[1], rows, true)
  session.edit({ operationId: 'clear', expectedRevision: session.revision, operations: reset.operations })
  const after = session.snapshot()
  expect(after.canvas.states[0].background).toEqual(step.background)
  expect(after.canvas.states[1].background).toBeUndefined()
  expect(after.canvas.states[1].visibleBlockIds).toEqual(['film'])
  expect(after.manifest.media).toEqual(['guide.mp4'])
})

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
  expect(layers.map(b => [b.id, b.frame.z])).toEqual([['text', 1], [id, 1], ['cover', 1], ['hidden', 1]])
  expect(saved.files['card.html']).toBe('<p>原文</p>')
  expect(saved.files[copy.path]).toBe('<p>新文</p>')
  expect(layers.filter(b => blockVisibleForReader(b)).map(b => b.id)).toEqual(['text', 'cover'])
  for (const state of saved.canvas.states) {
    const ids = state.id === second.id ? [id, 'cover'] : ['text', 'cover']
    expect(layers.filter(b => inScene(state, b)).map(b => b.id)).toEqual(ids)
    expect(layers.filter(b => blockVisibleForReader(b, state)).map(b => b.id)).toEqual(ids)
  }

  const reopened = new ProjectEditSession(saved)
  const step = saved.canvas.states[1]
  const details = sceneDifferences(saved, step)
  expect(details).toMatchObject([{ block: { id }, base: { id: 'text' }, label: expect.stringContaining('内容') }])
  const { next: duplicate, operations: duplicateOps } = duplicateScene(saved, step)
  reopened.edit({ operationId: 'duplicate', expectedRevision: reopened.revision, operations: duplicateOps })
  const copied = reopened.snapshot(), variant = copied.canvas.blocks.find(b => b.id === duplicate.visibleBlockIds![0])!
  expect(variant.id).not.toBe(id)
  expect(variant.path).not.toBe(copy.path)
  expect(copied.files[variant.path]).toBe('<p>新文</p>')
  expect(duplicate.visibleBlockIds).toEqual([variant.id, 'cover'])
  const reset = restoreSceneDifferences(copied, duplicate, sceneDifferences(copied, duplicate))
  reopened.edit({ operationId: 'reset', expectedRevision: reopened.revision, operations: reset.operations })
  const restored = reopened.snapshot()
  expect(restored.canvas.states[2].visibleBlockIds).toEqual(expect.arrayContaining(['text', 'cover']))
  expect(restored.canvas.states[1]).toEqual(step)
  expect(restored.canvas.blocks.some(b => b.id === variant.id)).toBe(false)
  expect(sceneDifferences(restored, restored.canvas.states[2])).toHaveLength(0)
  expect(reopened.undo()).toBe(true)
  expect(reopened.snapshot().canvas).toEqual(copied.canvas)
})
