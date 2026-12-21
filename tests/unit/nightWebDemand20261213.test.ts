// @vitest-environment node
import { promises as fs } from 'node:fs'
import { expect, it } from 'vitest'
import { buildToc, parseProject } from '../../src/core/v2/guolingProject'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const svg = (width: number) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="100"><rect width="100%" height="100%"/></svg>'

it('uses one image in independently sized blocks and retains the image visible only after a state change', async () => {
  const html = '<button data-state="second">Change</button>'
  const f = await htmlGlxFixture(html)
  const pages = [{ id: 'start', path: 'index.html', title: 'Start', width: 800, height: 600 }]
  const blocks = ['one.svg', 'one.svg', 'two.svg'].map((path, z) => ({
    id: 'block' + z, pageId: 'start', path, frame: { x: 10 + 210 * z, y: 90, w: 100 * (z + 1), h: 100, z },
  }))
  const project = parseProject({
    manifest: { schemaVersion: 2, projectId: 'sharedImages', title: 'Images', entry: 'index.html' },
    deck: { pages, toc: buildToc(pages) },
    canvas: { blocks, cameras: [], states: [
      { id: 'first', name: 'First', pageId: 'start', initial: true, visibleBlockIds: ['block0', 'block1'] },
      { id: 'second', name: 'Second', pageId: 'start', visibleBlockIds: ['block2'] },
    ] },
    bindings: { links: [] },
    files: { 'index.html': html, 'one.svg': svg(120), 'two.svg': svg(240), 'unused.svg': svg(300) },
  })
  const page = await f.offline(project)
  const images = page.locator('[data-block] img')
  const dimensions = () => images.evaluateAll(items => items.map(image => ({
    width: getComputedStyle(image.parentElement!).width, natural: (image as HTMLImageElement).naturalWidth,
    visible: !image.parentElement!.hidden,
  })))
  expect(await dimensions()).toEqual([
    { width: '100px', natural: 120, visible: true },
    { width: '200px', natural: 120, visible: true },
    { width: '300px', natural: 240, visible: false },
  ])
  await page.frameLocator('iframe').getByRole('button', { name: 'Change' }).click()
  expect((await dimensions()).map(i => i.visible)).toEqual([false, false, true])
  expect(await page.content()).not.toContain(Buffer.from(svg(300)).toString('base64'))
})

it('keeps distinct SVG fragments attached to the same embedded source after cold open', async () => {
  const html = '<img src="shape.svg#left"><img src="shape.svg#right">'
  const f = await htmlGlxFixture(html)
  await fs.writeFile(f.file('shape.svg'), svg(120).replace('</svg>', '<view id="left" viewBox="0 0 60 100"/><view id="right" viewBox="60 0 60 100"/></svg>'))
  const project = await f.reopen((await f.workflow({ from: 'entry.html' })).documentId)
  expect(Object.keys(project.files).filter(name => name.endsWith('shape.svg'))).toHaveLength(1)
  const page = await f.offline(project)
  const images = await page.locator('img').evaluateAll(items => items.map(element => {
    const image = element as HTMLImageElement
    const url = new URL(image.src)
    return { url: image.src.split('#')[0], fragment: url.hash, width: image.naturalWidth }
  }))
  expect(images.map(i => i.fragment)).toEqual(['#left', '#right'])
  expect(images[0].url).toMatch(/^data:image\/svg\+xml;base64,/)
  expect(images[1].url).toBe(images[0].url)
  expect(images.every(i => i.width > 0)).toBe(true)
})
