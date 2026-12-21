// @vitest-environment node
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { block, glxProjectGateway, page } from '../helpers/glxProjectGateway'

const art = 'assets/art.png'
const pixels = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
async function sample() {
  const h = await glxProjectGateway({ [art]: pixels, 'next.html': '<h1>第二页</h1>',
    'notes.txt': '原始来源 https://example.org/library/art' })
  await h.change([
    { op: 'page.add', page: { ...page('next'), nextPageId: 'start' } },
    { op: 'block.place', block: block('first-art', art) },
    { op: 'block.place', block: block('second-art', art, 'next') },
    { op: 'state.add', state: { id: 'one', name: '显示', pageId: 'start', visibleBlockIds: ['first-art'] } },
    { op: 'state.add', state: { id: 'two', name: '隐藏', pageId: 'next', visibleBlockIds: [] } },
    { op: 'camera.add', camera: { id: 'zoom', name: '镜头', pageId: 'start', blockId: 'first-art' } },
  ])
  const reopen = async () => {
    const file = join(h.root, '共享原件.glx')
    await h.host.saveGlx(h.documentId, file)
    return modelToProjectData(await readGlxModel(file))
  }
  return { ...h, reopen, remove: h.request([{ op: 'page.remove', pageId: 'start' }]) }
}

it('removes only the deleted page’s references, retaining hidden state and shared original across a cold read', async () => {
  const h = await sample()
  await applyProjectEditToSession(h.owner, h.remove)
  const project = await h.reopen()
  expect(project.manifest.entry).toBe('next.html')
  expect(project.deck.pages).toEqual([page('next')])
  expect(project.deck.toc).toEqual([{ pageIds: ['next'] }])
  expect(project.canvas).toMatchObject({ cameras: [], blocks: [block('second-art', art, 'next')],
    states: [{ id: 'two', visibleBlockIds: [] }] })
  expect(project.files[art]).toEqual(pixels)
})

it('allows unrelated changes but rejects deleting a page whose visibility changed since capture', async () => {
  const h = await sample()
  await h.human([{ op: 'page.update', pageId: 'next', patch: { title: '人工名称', nextPageId: null } }])
  const remove = h.request(h.remove.operations)
  await h.human([{ op: 'block.move', blockId: 'second-art', x: 12, y: 120 }])
  await applyProjectEditToSession(h.owner, remove)
  expect(h.snapshot().deck.pages).toMatchObject([{ title: '人工名称' }])
  expect(h.snapshot().canvas.blocks[0].frame).toMatchObject({ x: 12, y: 120 })
  const stale = h.request([{ op: 'page.remove', pageId: 'next' }])
  await h.human([{ op: 'state.update', stateId: 'two', patch: { visibleBlockIds: ['second-art'] } }])
  const before = h.snapshot()
  await expect(applyProjectEditToSession(h.owner, stale)).rejects.toThrow('project-edit-conflict')
  expect(h.snapshot()).toEqual(before)
})

it('keeps provenance in the author project and delivers shared image bytes without a network dependency', async () => {
  const h = await sample()
  const project = await h.reopen()
  expect(project.files['notes.txt']).toContain('https://example.org/library/art')
  expect(project.files[art]).toEqual(pixels)
  const { html } = await compileDelivery(project)
  expect(html).toContain('data:image/png;base64,' + pixels.toString('base64'))
  expect(html).not.toContain('example.org')
})
