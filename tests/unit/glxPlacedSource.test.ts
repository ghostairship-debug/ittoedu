// @vitest-environment node
import { expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { deliveryFiles } from '../../src/core/v2/glxDeliveryFiles'
import { buildToc } from '../../src/core/v2/guolingProject'
import { directPlacementCount, sourceUsages } from '../../src/core/v2/glxSourceUsage'
import { sharedPageImport } from '../../src/core/v2/sharedPageImport'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { GlxWorkbookUsage } from '../../src/renderer/glx/GlxSharedEdit'
import type { GlxSourceEdit } from '../../src/shared/workbench/glxDesktop'
import { glxOfficeSession, roster } from '../helpers/glxOfficeSession'
import { block, page } from '../helpers/glxProjectGateway'

const html = '<h1>夜航天文营</h1><b id="count">42</b>'
const replacement = html.replace('天文', '星空')
const here: GlxSourceEdit = { path: 'index.html', pageId: 'second', blockId: 'view', scope: 'one' }

async function setup(entry = html, extra: Record<string, string | Uint8Array> = {}) {
  const h = await glxOfficeSession({ 'index.html': entry, 'second.html': '<main></main>', ...extra })
  const data = h.snapshot()
  data.deck.pages.push(page('second'))
  data.deck.toc = buildToc(data.deck.pages)
  data.canvas.blocks.push({ ...block('view', 'index.html', 'second'), frame: { x: 320, y: 180, w: 640, h: 360, z: 2 },
    rotation: 8, opacity: 0.9, outlets: [{ id: 'more', pageId: data.deck.pages[0].id }] })
  if (extra['原表.xlsx']) {
    data.bindings.links.push({ id: 'count', from: { path: '原表.xlsx', sheet: '原表', field: 'B2' },
      to: { path: 'index.html', field: 'count' } })
    data.bindings.publicCells = [{ path: '原表.xlsx', sheet: '原表', cells: ['B2'], pages: ['index.html'] }]
  }
  await h.session.commit(data, h.session.revision)
  const change = (edit: GlxSourceEdit, source = replacement, path = edit.path) => operateGlx(h.host, undefined!, {
    type: 'source', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, path, source, edit,
  })
  return { ...h, change }
}

it('counts all mixed cards once and forks their program together from a separate block', async () => {
  const source = '<main><section class="slide" id="sea"><h2>海</h2></section>' +
    '<section class="slide" id="sky"><h2>天</h2></section></main>'
  const h = await setup(source)
  const data = h.snapshot()
  const [a, b] = sharedPageImport(data.deck.pages[0], source)!
  data.deck.pages = [a, data.deck.pages[1], b]
  data.deck.toc = buildToc(data.deck.pages)
  await h.session.commit(data, h.session.revision)
  expect(directPlacementCount(data, here.path)).toBe(2)
  expect(sourceUsages(data, here.path, b.id).map(use => use.pageId)).toEqual([b.id, 'second'])
  const changed = source.replace('天', '云')
  await h.change({ pageId: b.id, path: here.path, scope: 'one' }, changed)
  const saved = await h.save()
  const entry = saved.manifest.entry
  expect(entry).not.toBe(here.path)
  expect(saved.deck.pages.map(p => p.path)).toEqual([entry, 'second.html', entry])
  expect(directPlacementCount(saved, entry)).toBe(1)
  expect(saved.files[entry]).toBe(changed)
  expect(saved.files[here.path]).toBe(source)
  expect(saved.canvas.blocks[0].path).toBe(here.path)
})

it('returns only the committed revision for subscribed page edits and preserves full replies for other clients', async () => {
  const h = await setup()
  const before = h.snapshot().deck.pages[1]
  const request = { type: 'project', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    operations: [{ op: 'page.update', pageId: before.id, patch: { title: '观测安排' } }] }
  const receipt = await operateGlx(h.host, undefined!, { ...request, headOnly: true })
  expect(receipt).not.toHaveProperty('model')
  expect(receipt).toMatchObject({ epoch: h.epoch, revision: request.baseRevision + 1 })
  expect(h.snapshot().deck.pages[1]).toMatchObject({ title: '观测安排', path: before.path })
  await expect(operateGlx(h.host, undefined!, { ...request, headOnly: true })).rejects.toThrow('工程已更新')
  expect((await h.history('undo')).deck.pages[1]).toEqual(before)
  const full = await operateGlx(h.host, undefined!, { ...request, baseRevision: h.session.revision })
  expect(full).toHaveProperty('model.resources.assets')
})

it('applies source ranges to the chosen placement only on the exact original revision', async () => {
  const h = await setup()
  const from = html.indexOf('天文')
  const request = { type: 'source', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    path: here.path, edit: here, source: '星空', range: { from, to: from + 2 }, headOnly: true }
  await expect(operateGlx(h.host, undefined!, { ...request, range: { from, to: html.length + 1 } })).rejects.toThrow()
  const receipt = await operateGlx(h.host, undefined!, request)
  expect(receipt).not.toHaveProperty('model')
  const data = h.snapshot(), copy = data.canvas.blocks[0].path
  expect(data.files).toMatchObject({ [here.path]: html, [copy]: replacement })
  await expect(operateGlx(h.host, undefined!, request)).rejects.toThrow('工程已更新')
  expect((await h.history('undo')).files[copy]).toBeUndefined()
})

it('detaches a view in place, preserves its workbook and stores the complete edit in one undo step', async () => {
  const h = await setup(html, { '原表.xlsx': await roster() })
  const before = h.snapshot()
  await h.change(here)
  const updated = h.snapshot(), copy = updated.canvas.blocks[0].path
  expect(copy).not.toBe('index.html')
  expect(updated.canvas.blocks).toEqual([{ ...before.canvas.blocks[0], path: copy, shared: false }])
  expect(updated.files).toMatchObject({ 'index.html': html, [copy]: replacement })
  expect(updated.bindings.links.map(link => link.from.path)).toEqual(['原表.xlsx', '原表.xlsx'])
  expect(updated.bindings.publicCells?.[0].pages).toEqual(['index.html', copy])
  expect((await h.history('undo')).files[copy]).toBeUndefined()
  expect(h.snapshot().canvas.blocks).toEqual(before.canvas.blocks)
  await h.history('redo')
  expect((await h.save()).files[copy]).toBe(replacement)
  await h.edit('原表.xlsx', [{ sheet: '原表', cell: 'B2', value: 61 }])
  expect(h.snapshot().files).toMatchObject({ 'index.html': html.replace('42', '61'), [copy]: replacement.replace('42', '61') })
  expect((await h.history('undo')).files).toMatchObject({ 'index.html': html, [copy]: replacement })
}, 20000)

it('updates every reference explicitly, or rebinds just the actual entry page without a block id', async () => {
  const h = await setup()
  await h.change({ ...here, scope: 'all' })
  expect(h.snapshot().files['index.html']).toBe(replacement)
  expect(sourceUsages(h.snapshot(), 'index.html')).toHaveLength(2)
  const before = await h.history('undo')
  expect(before.files['index.html']).toBe(html)
  await h.change({ path: here.path, pageId: before.deck.pages[0].id, scope: 'one' })
  const data = h.snapshot()
  expect(data.deck.pages[0].path).toBe(data.manifest.entry)
  expect(data.files[data.manifest.entry]).toBe(replacement)
  expect(data.files[data.canvas.blocks[0].path]).toBe(html)
})

it('rewires an external script locally and leaves unsupported indirect imports intact', async () => {
  const script = 'js/data.js', original = 'const title = "天文"', updated = 'const title = "星空"'
  const h = await setup('<base href="js/"><script src="data.js?v=1"></script>', { [script]: original })
  await h.change(here, updated, script)
  const data = h.snapshot(), entry = data.canvas.blocks[0].path
  const loaded = deliveryFiles(data, new Set([entry]))
  expect(loaded.has(script)).toBe(false)
  expect([...loaded].some(path => data.files[path] === updated)).toBe(true)
  expect(data.files[script]).toBe(original)
  expect(data.files[entry]).toContain('?v=1')
  const indirect = await setup('<script type="module" src="main.js"></script>', { 'main.js': 'import "./js/data.js"', [script]: original })
  const revision = indirect.session.revision
  await expect(indirect.change(here, updated, script)).rejects.toThrow('无法单独')
  expect(indirect.session.revision).toBe(revision)
  expect(indirect.snapshot().files[script]).toBe(original)
})

it('reports workbook reads in placed external scripts and excludes unreferenced files and other cells', async () => {
  const h = await setup('<base href="js/"><script src="stock.js?v=1"></script>', {
    'js/stock.js': 'window.workbook?.sheet("订单")?.cell("D5")',
    'unused.js': 'window.workbook.sheet("订单").cell("D6")',
    'second.html': '<a href="unused.js">说明</a>',
  })
  const project = h.snapshot(), path = '订单.xlsx'
  project.bindings.publicCells = [{ path, sheet: '订单', cells: ['D5', 'D6'] }]
  const render = (cell: string) => renderToStaticMarkup(createElement(GlxWorkbookUsage, { project, path, sheet: '订单', cell }))
  expect(render('D5')).toContain('联动 2 处')
  expect(render('D6')).toBe('')
})
