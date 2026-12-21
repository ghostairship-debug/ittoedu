// @vitest-environment node
import { expect, it } from 'vitest'
import { block, page, programSession } from '../helpers/glxProgramSession'

const chart = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="220"><rect width="90" height="30"/><text y="50">30 人</text></svg>'
const table = '<table><tr><th>人数</th></tr><tr><td>30</td></tr></table>'
const create = (h: Awaited<ReturnType<typeof programSession>>, path: string, content: string) =>
  h.file('write', { mode: 'create', path, content })

it('uses each created file receipt for direct placement, read and update without a directory lookup', async () => {
  const h = await programSession({ 'index.html': '<h1>原稿</h1>' })
  const main = await create(h, 'pages/detail.html', '<h1>详情</h1>')
  const figure = await create(h, 'figures/chart.svg', chart)
  const data = await create(h, 'tables/detail.html', table)
  const before = h.owner.read()
  const result = await h.project([
    { op: 'page.add', page: page('detail', main.path) },
    { op: 'block.place', block: block('chart', figure.path, 'detail') },
    { op: 'block.place', block: { ...block('table', data.path, 'detail'), frame: { x: 680, y: 40, w: 570, h: 360, z: 1 } } },
  ])
  expect(result).toMatchObject({ kind: 'read' })
  expect(h.owner.read()).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1 })
  for (const [receipt, original, oldText, newText] of [
    [figure, chart, '30 人', '38 人'], [data, table, '>30<', '>38<'],
  ] as const) {
    expect(receipt.version).toBeTruthy()
    const observed = await h.file('read', { path: receipt.path, version: receipt.version })
    expect(observed.content).toBe(original)
    await h.file('patch', { path: receipt.path, oldText, newText, expectedVersion: observed.version })
  }
  const reopened = await h.save()
  expect(reopened.files[figure.path]).toContain('38 人')
  expect(reopened.files[data.path]).toContain('<td>38</td>')
  expect(reopened.files['index.html']).toBe('<h1>原稿</h1>')
  expect(reopened.canvas.blocks.map(({ pageId, path }) => [pageId, path])).toEqual([
    ['detail', figure.path], ['detail', data.path],
  ])
})

it('keeps content on its own page around empty drafts and undoes the complete layout in one step', async () => {
  const h = await programSession({ 'index.html': '<h1>原稿</h1>' })
  const pages = ['blankA', 'fullA', 'blankB', 'fullB'].map(id => page(id, id + '.html'))
  for (const item of pages) await create(h, item.path, item.id.startsWith('blank') ? '<main></main>' : '<h1>' + item.id + '</h1>')
  const a = await create(h, 'a.html', table), b = await create(h, 'b.html', table.replace('30', '40'))
  const before = h.snapshot()
  expect(await h.project([
    ...pages.map(item => ({ op: 'page.add' as const, page: item })),
    { op: 'block.place', block: block('tableA', a.path, 'fullA') },
    { op: 'block.place', block: block('tableB', b.path, 'fullB') },
  ])).toMatchObject({ kind: 'read' })
  const after = h.snapshot()
  expect(after.deck.pages.map(item => item.id)).toEqual([...before.deck.pages, ...pages].map(item => item.id))
  expect(pages.map(item => after.canvas.blocks.filter(block => block.pageId === item.id)
    .map(block => after.files[block.path]))).toEqual([[], [table], [], [table.replace('30', '40')]])
  const undone = await h.history('undo')
  expect(undone.deck.pages).toEqual(before.deck.pages)
  expect(undone.canvas.blocks).toEqual(before.canvas.blocks)
  expect(undone.files[a.path]).toBe(table)
})
