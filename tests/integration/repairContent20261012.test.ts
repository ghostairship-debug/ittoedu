// @vitest-environment node
import { expect, it } from 'vitest'
import sharp from 'sharp'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { block, page, programSession } from '../helpers/glxProgramSession'

it('adds mixed originals and a camera in one edit, retaining previous content through undo, redo and cold open', async () => {
  const files = { 'main.html': '<p>人工正文</p>', 'lesson.html': '<p>第 2 页</p>', 'notes.md': '连续正文',
    'panorama.html': '<canvas></canvas>', 'end.html': '<p>总结</p>' }
  const h = await programSession(files), original = h.snapshot()
  const pages = Object.keys(files).slice(1).map((path, i) => page('added-' + i, path))
  expect(await h.project([
    ...pages.map(item => ({ op: 'page.add' as const, page: item })),
    { op: 'camera.add', camera: { id: 'close', pageId: pages[2]!.id, name: '局部', viewport: { x: 10, y: 20, w: 300, h: 200 } } },
  ])).toMatchObject({ kind: 'read', data: { revision: 1 } })
  expect(h.owner.read().undoDepth).toBe(1)
  for (const item of pages) {
    expect((await h.file('read', { path: item.path })).content).toBe(files[item.path as keyof typeof files])
  }
  expect(await h.history('undo')).toEqual(original)
  await h.history('redo')
  const cold = await h.save()
  expect(cold.deck.pages).toEqual([...original.deck.pages, ...pages])
  expect(cold.canvas.cameras).toMatchObject([{ id: 'close', pageId: pages[2]!.id }])
  expect(cold.files).toEqual(files)
})

it('assembles twelve editable sources in one transaction, retains the first page and refuses conflicting retries', async () => {
  const photo = await sharp({ create: { width: 16, height: 9, channels: 3, background: '#276a58' } }).jpeg().toBuffer()
  const originals = Array.from({ length: 12 }, (_, i) => ['page-' + i + '.html',
    '<link rel="stylesheet" href="shared.css"><h1>观察 ' + (i + 1) + '</h1><button onclick="this.textContent=42">显示</button>'] as const)
  const h = await programSession({ ...Object.fromEntries(originals), 'shared.css': 'h1{color:#246}', 'photo.jpg': photo })
  const first = h.snapshot().deck.pages[0]!
  const operations: ProjectEditInput['operations'] = [
    { op: 'page.update', pageId: first.id, patch: { title: '观察 1' } },
    ...originals.slice(1).map(([path], i) => ({ op: 'page.add' as const, page: page('观察 ' + (i + 2), path) })),
    { op: 'block.place', block: block('photo', 'photo.jpg', first.id) },
  ]
  const input = { operationId: 'all-pages', expectedRevision: h.initial.revision, operations }
  const receipt = await h.tool('project.edit', input)
  expect(receipt).toMatchObject({ kind: 'read', data: { revision: 1 } })
  expect(await h.tool('project.edit', input)).toMatchObject({ kind: 'read', data: { revision: 1 } })
  expect(await h.tool('project.edit', { ...input, operationId: 'conflicting-append' })).toMatchObject({ kind: 'error' })
  expect(h.owner.read()).toMatchObject({ revision: 1, undoDepth: 1 })
  const cold = await h.save()
  expect(cold.deck.pages[0]!.id).toBe(first.id)
  expect(cold.deck.pages.map(p => p.title)).toEqual(originals.map((_, i) => '观察 ' + (i + 1)))
  for (const [path, text] of originals) expect(cold.files[path]).toBe(text)
  expect(cold.files['shared.css']).toBe('h1{color:#246}')
  expect(cold.canvas.blocks).toMatchObject([{ id: 'photo', path: 'photo.jpg', pageId: first.id }])
  expect(await sharp(cold.files['photo.jpg'] as Uint8Array).metadata()).toMatchObject({ format: 'jpeg', width: 16, height: 9 })
  expect((await h.history('undo')).deck.pages).toEqual([first])
})

it('replaces a module with multiple new HTML roots without rewriting its frame, neighboring originals or state', async () => {
  const path = 'module.html'
  const h = await programSession({ 'index.html': '<main>页面</main>', [path]: '<b>旧子节点</b>', 'neighbor.html': '<p>其他</p>' })
  expect(await h.project([
    { op: 'block.place', block: block('target', path) },
    { op: 'block.place', block: block('neighbor', 'neighbor.html') },
    { op: 'state.add', state: { id: 'visible', pageId: 'start', name: '已显示', initial: true, visibleBlockIds: ['target'] } },
    { op: 'camera.add', camera: { id: 'focus', pageId: 'start', name: '细看', blockId: 'target' } },
  ])).toMatchObject({ kind: 'read' })
  const baseline = h.snapshot()
  await h.file('patch', { path, oldText: '旧子节点', newText: '投影修改有效' })
  expect(h.snapshot().files[path]).toContain('投影修改有效')
  expect(await h.history('undo')).toEqual(baseline)
  const replacement = '<button onclick="advance()">第一部分</button><p>第二部分</p><script>function advance(){alert(42)}</script>'
  const { version } = await h.file('read', { path })
  await h.file('write', { path, mode: 'replace', content: replacement, expectedVersion: version })
  expect(await h.history('undo')).toEqual(baseline)
  await h.history('redo')
  const cold = await h.save()
  expect(cold.canvas).toEqual(baseline.canvas)
  expect(cold.files).toEqual({ ...baseline.files, [path]: replacement })
})

it.each(['notes.md', 'lesson.html'])('does not mix versions of %s when paginating after a human change', async path => {
  const source = '正文'.repeat(60) + '旧史料'
  const h = await programSession({ 'index.html': '<main>正文</main>', [path]: source })
  const first = await h.file('read', { path, limit: 25 })
  expect(first).toMatchObject({ revision: 0, content: source.slice(0, 25), nextOffset: 25 })
  const args = { path, offset: first.nextOffset, version: first.version }
  expect((await h.file('read', args)).content).toBe(source.slice(25))
  await h.author(path, '旧史料', '新增史料')
  expect(await h.raw('read', args)).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(await h.file('read', { path, offset: 0 })).toMatchObject({ revision: 1, content: source.replace('旧史料', '新增史料') })
})

it('duplicates a page with its own local visibility and camera links while keeping shared source and external navigation', async () => {
  const h = await programSession({ 'main.html': '<h1>首屏</h1>', 'lesson.html': '<button>进入</button>', 'graph.svg': '<svg/>' })
  const main = h.snapshot().deck.pages[0]!
  expect(await h.project([
    { op: 'page.add', page: { ...page('lesson', 'lesson.html'), nextPageId: main.id } },
    { op: 'block.place', block: block('graph', 'graph.svg', 'lesson') },
    { op: 'state.add', state: { id: 'result', name: '答案', pageId: 'lesson', visibleBlockIds: ['graph'] } },
    { op: 'camera.add', camera: { id: 'detail', pageId: 'lesson', blockId: 'graph', name: '图示' } },
  ])).toMatchObject({ kind: 'read' })
  const before = h.snapshot()
  expect(await h.project([{ op: 'page.duplicate', pageId: 'lesson', newPageId: 'copy', path: 'copy.html' }]))
    .toMatchObject({ kind: 'read' })
  expect(await h.history('undo')).toEqual(before)
  await h.history('redo')
  const cold = await h.save()
  expect(cold.deck.pages.slice(0, 2)).toEqual(before.deck.pages)
  expect(cold.deck.pages[2]).toMatchObject({ id: 'copy', path: 'copy.html', nextPageId: main.id })
  const copied = cold.canvas.blocks.find(b => b.pageId === 'copy')!
  expect(copied.path).toBe('graph.svg')
  expect(copied.id).not.toBe('graph')
  expect(cold.canvas.states.find(s => s.pageId === 'copy')?.visibleBlockIds).toEqual([copied.id])
  expect(cold.canvas.cameras.find(c => c.pageId === 'copy')?.blockId).toEqual(copied.id)
})
