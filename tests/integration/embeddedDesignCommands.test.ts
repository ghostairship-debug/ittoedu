// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { compileDelivery } from '../../src/core/delivery'
import { readDesignArchive } from '../../src/shared/workbench/designArchive'

it('round trips a layered design, projects only its artwork to readers and preserves copies and undo in GLX', async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { newDesign, newLayer } from './src/renderer/workbench/studio/designBoard'
      import { packDesign, unpackDesign } from './src/renderer/workbench/studio/designArchive'
      import { designPng } from './src/renderer/workbench/studio/designRender'

      window.art = async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 80; canvas.height = 48
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#227766'; ctx.fillRect(0, 0, 80, 48)
        const image = await new Promise(resolve => canvas.toBlob(resolve))
        const source = { ...newDesign(), name: '海报', width: 80, height: 48, layers: [
          newLayer('image', { image, group: 'g', width: 80, height: 48 }),
          newLayer('rectangle', { group: 'g', x: 0, y: 0, width: 20, height: 48, color: '#ef9933' }),
          newLayer('text', { hidden: true, locked: true, text: '私有注释' }),
        ] }
        const archive = await packDesign(source)
        const original = await unpackDesign(new Blob([archive]), { preserveIds: true })
        const copy = await unpackDesign(new Blob([archive]))
        const moved = { ...original, layers: original.layers.map((layer, i) => i === 1 ? { ...layer, x: 48, flipY: true } : layer) }
        async function artwork(board) {
          const image = await designPng(board)
          const bitmap = await createImageBitmap(image)
          ctx.drawImage(bitmap, 0, 0); bitmap.close()
          return { png: Array.from(new Uint8Array(await image.arrayBuffer())),
            pixel: Array.from(ctx.getImageData(8, 8, 1, 1).data).slice(0, 3),
            archive: new TextDecoder().decode(await packDesign(board)) }
        }
        const ids = design => [design.id, ...design.layers.map(l => l.id), design.layers[0].group]
        return { original: await artwork(original), copy: await artwork(copy), moved: await artwork(moved),
          ids: ids(source), adopted: ids(original), cloned: ids(copy), image: original.layers[0].image.type }
      }
    ` }, bundle: true, write: false, platform: 'browser', format: 'iife',
  })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.route('http://localhost/design', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
    await page.goto('http://localhost/design')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const { original, moved, copy, ids, adopted, cloned, image } = await page.evaluate(() => Reflect.get(window, 'art')())
    expect(ids).toEqual(adopted)
    for (const id of ids) expect(cloned).not.toContain(id)
    expect(image).toBe('image/png')
    expect(original.pixel).toEqual([239, 153, 51])
    expect(moved.pixel).toEqual([34, 119, 102])
    expect(copy.pixel).toEqual(original.pixel)
    const path = '海报.png', file = '海报.design.json'
    const scope = await glxOfficeSession({ [path]: Uint8Array.from(original.png), [file]: original.archive,
      '独立.png': Uint8Array.from(copy.png), '独立.design.json': copy.archive })
    const project = scope.snapshot()
    project.canvas.blocks = [path, path, '独立.png'].map((path, z) => ({
      id: 'poster' + z, pageId: 'start', path, shared: z < 2, frame: { x: z * 100, y: 0, z, w: 80, h: 48 },
    }))
    await scope.session.commit(project, scope.session.revision)
    const depth = scope.owner.read().undoDepth
    const next = scope.snapshot(), expected = scope.session.revision
    next.files[path] = Uint8Array.from(moved.png)
    next.files[file] = moved.archive
    await scope.session.commit(next, expected)
    await expect(scope.session.commit(project, expected)).rejects.toThrow('工程已改变')
    expect(scope.owner.read().undoDepth).toBe(depth + 1)
    const before = await scope.history('undo')
    expect(readDesignArchive(before.files[file] as string).board.layers[1].x).toBe(0)
    await scope.history('redo')
    const saved = await scope.save()
    const board = readDesignArchive(saved.files[file] as string).board
    expect(board.id).toBe(ids[0])
    expect(board.layers[1]).toMatchObject({ x: 48, flipY: true })
    expect(board.layers[2]).toMatchObject({ text: '私有注释', hidden: true, locked: true })
    expect(readDesignArchive(saved.files['独立.design.json'] as string).board.layers[1].x).toBe(0)
    const { html } = await compileDelivery(saved, {})
    expect(html).toContain('data:image/png')
    expect(html).not.toMatch(/私有注释|designVersion|designView|guoling\.design/)
    expect(html).not.toContain(Buffer.from(moved.archive).toString('base64'))
  } finally { await browser.close() }
}, 30000)
