// @vitest-environment node
import { expect, it } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileDelivery } from '../../src/core/delivery'
import { prepareProjectEdit, type ProjectEditInput } from '../../src/core/v2/projectEdit'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { readDesignArchive } from '../../src/shared/workbench/designArchive'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

const artwork = '原画.design.json', card = '参观.html', copy = '散步.html'
const museum = '<!doctype html><meta charset="utf-8"><style>button{width:150px;height:56px;border-radius:50%}</style>' +
  '<button aria-label="博物馆 &quot;&lt;A&gt;&quot;" data-jump="museum">博物馆</button>'
const park = museum.replaceAll('博物馆', '花园').replace('data-jump="museum"', 'data-jump="park"')
const page = (id: string) => ({ id, title: id, path: id + '.html', width: 800, height: 450 })
const detail = (name: string) => '<h1>' + name + '</h1><button data-jump="start">返回地图</button>'

it('keeps shared and independent hotspots correctly targeted after moving, copying, undo, reopen and reader export', async () => {
  const board = newDesign()
  board.layers = [newLayer('text', { text: '博物馆' }), newLayer('text', { text: '内部注释', hidden: true })]
  const scope = await glxOfficeSession({
    [artwork]: JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] }),
    'index.html': '<h1>周末地图</h1>', [card]: museum,
    'museum.html': detail('展馆导览'), 'park.html': detail('花园路线'),
  })
  const edit = async (operationId: string, operations: ProjectEditInput['operations']) => {
    const expectedRevision = scope.session.revision
    const { next } = prepareProjectEdit(scope.snapshot(), expectedRevision, { operationId, expectedRevision, operations })
    await scope.session.commit(next, expectedRevision)
  }
  await edit('map', [
    { op: 'page.add', page: page('museum') }, { op: 'page.add', page: page('park') },
    { op: 'block.place', block: { id: 'first', pageId: 'start', shared: true, path: card,
      frame: { x: 40, y: 120, z: 1, w: 200, h: 100 } } },
    { op: 'block.duplicate', blockId: 'first', newBlockId: 'shared' },
    { op: 'block.move', blockId: 'shared', x: 300, y: 120, z: 2 },
    { op: 'block.duplicate', blockId: 'first', newBlockId: 'independent', copyPath: copy },
    { op: 'block.move', blockId: 'independent', x: 560, y: 120, z: 3 },
  ])
  const before = scope.snapshot(), expected = scope.session.revision
  const patched = scope.snapshot()
  patched.files[copy] = park
  patched.files[card] = museum.replace('>博物馆<', '>参观展馆<')
  await scope.session.commit(patched, expected)
  await expect(scope.session.commit(before, expected)).rejects.toThrow('工程已改变')
  const undone = await scope.history('undo')
  expect(undone.files[card]).toBe(museum)
  expect(undone.files[copy]).toBe(museum)
  await scope.history('redo')
  const saved = await scope.save()
  expect(readDesignArchive(saved.files[artwork] as string).board.layers[1]).toMatchObject({ text: '内部注释', hidden: true })
  expect(saved.canvas.blocks.map(block => [block.path, block.frame.x])).toEqual([[card, 40], [card, 300], [copy, 560]])
  const { html } = await compileDelivery(saved, {})
  expect(html).not.toMatch(/内部注释|guoling\.design|原画\.design/)
  expect(html).not.toContain(Buffer.from(saved.files[artwork] as string).toString('base64'))
  const file = join(scope.root, '地图.html')
  await writeFile(file, html)
  const browser = await launchTestChromium()
  try {
    const reader = await browser.newPage({ offline: true })
    const errors: string[] = []
    reader.on('pageerror', event => errors.push(event.message))
    await reader.goto(pathToFileURL(file).href)
    const home = reader.locator('[data-page="start"]')
    for (const id of ['first', 'independent', 'shared']) {
      const independent = id === 'independent'
      const label = independent ? '花园' : '博物馆'
      await home.waitFor({ state: 'visible' })
      const link = home.frameLocator('[data-block="' + id + '"] iframe').getByRole('button', { name: label + ' "<A>"' })
      expect(await link.textContent({ timeout: 4000 })).toBe(independent ? '花园' : '参观展馆')
      await link.click({ timeout: 4000 })
      const target = reader.locator('section:not([hidden])').frameLocator(':scope > iframe')
      await target.getByRole('heading', { name: independent ? '花园路线' : '展馆导览' }).waitFor({ state: 'visible', timeout: 4000 })
      await target.getByRole('button', { name: '返回地图' }).click({ timeout: 4000 })
    }
    await home.waitFor({ state: 'visible', timeout: 4000 })
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)
