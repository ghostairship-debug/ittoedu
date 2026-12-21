// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { block, glxProjectGateway, page } from '../helpers/glxProjectGateway'

vi.mock('electron', () => ({ app: {} }))

async function named() {
  const h = await glxProjectGateway({ '卡片/正文.html': '<h1>作者原文</h1>', '讲义.html': '另页' })
  await h.human([
    { op: 'page.update', pageId: 'start', patch: { title: '人工标题' } },
    { op: 'page.add', page: page('other', '讲义', '讲义.html') },
    { op: 'block.place', block: block('text', '卡片/正文.html') },
    { op: 'camera.add', camera: { id: 'detail', pageId: 'start', blockId: 'text', name: '人工镜头' } },
    { op: 'state.add', state: { id: 'shown', pageId: 'start', name: '显示正文', visibleBlockIds: ['text'] } },
  ])
  return h
}

it('delivers saved names in page and canvas relationships without renaming source addresses or author data', async () => {
  const h = await named()
  const current = h.snapshot()
  const saved = await h.save()
  expect((await h.section('deck')).pages[0]).toMatchObject({ title: '人工标题', path: 'index.html' })
  const canvas = await h.section('canvas')
  expect(canvas).toEqual(saved.canvas)
  expect(canvas.cameras).toMatchObject([{ name: '人工镜头', blockId: 'text' }])
  expect(canvas.states).toMatchObject([{ name: '显示正文', visibleBlockIds: ['text'] }])
  const path = canvas.blocks[0].path
  expect(await h.tool('file.list', { source: 'project', path: '卡片' })).toMatchObject({ kind: 'read', data: {
    files: [{ path: '卡片/正文.html', type: 'text' }],
  } })
  expect((await h.readSource(path)).content).toBe('<h1>作者原文</h1>')
  expect(h.snapshot()).toEqual(current)
})

it('keeps camera, state and page IDs through human rename and page reorder', async () => {
  const h = await named()
  const { cameras: [camera], states: [state], blocks: [text] } = await h.section('canvas')
  const before = await h.readSource(text.path)
  await h.human([
    { op: 'camera.update', cameraId: camera.id, patch: { name: '总览/保留🟢' } },
    { op: 'state.update', stateId: state.id, patch: { name: '人工状态' } },
    { op: 'page.update', pageId: 'start', patch: { title: '我的总览/保留🟢' } },
    { op: 'page.move', pageId: 'other', index: 0 },
  ])
  const after = await h.section('canvas')
  expect(after.cameras[0]).toEqual({ ...camera, name: '总览/保留🟢' })
  expect(after.states[0]).toEqual({ ...state, name: '人工状态' })
  expect((await h.section('deck')).pages[1]).toMatchObject({ id: camera.pageId, title: '我的总览/保留🟢' })
  expect(after.blocks[0]).toEqual(text)
  expect(await h.readSource(before.path)).toMatchObject({ version: before.version, content: before.content })
})

it('lists paths and relationship names without projecting or disclosing source content', async () => {
  const h = await named()
  const before = h.owner.read().revision
  for (const result of [await h.tool('file.list', { source: 'project' }), await h.section('deck'), await h.section('canvas')]) {
    expect(JSON.stringify(result)).not.toContain('作者原文')
  }
  expect((await h.readSource('卡片/正文.html')).content).toContain('作者原文')
  expect(h.owner.read().revision).toBe(before)
})
