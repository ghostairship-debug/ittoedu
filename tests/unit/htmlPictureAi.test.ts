// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('uses current picture, mask, visible frame and original reference, then applies edits through native controls', async () => {
  const bundle = await build({ stdin: { contents: `
    export { pictureContext } from './src/renderer/documentFiles/html/htmlPictureAi'
    export { pictureHotspots } from './src/shared/html/preview/visualSelection'
    export { hotspotStyleEdits } from './src/renderer/documentFiles/html/htmlVisualEdits'
  `, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', globalName: 'Lab' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: `<div style="width:120px;height:120px;position:relative">
      <img style="display:block;width:100%;height:100%;object-fit:cover;pointer-events:none">
      <button style="position:absolute;left:10%;top:10%;width:15%;height:20%" onclick="this.textContent='OK'">A</button>
    </div>` }))
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
    const result = await page.evaluate(async () => {
      const { pictureContext, pictureHotspots, hotspotStyleEdits } = (window as any).Lab
      const c = document.createElement('canvas')
      c.width = 360; c.height = 120
      const ctx = c.getContext('2d')!
      ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 360, 120)
      const originalPictureSource = c.toDataURL()
      ctx.fillStyle = 'blue'; ctx.fillRect(120, 0, 120, 120)
      const image = document.querySelector('img')!
      image.src = c.toDataURL()
      await image.decode()
      const png = new Uint8Array(await (await fetch(image.src)).arrayBuffer())
      const report = { kind: 'image', handle: 'h', domPath: [{ name: 'img' }], attributeName: 'src',
        rect: image.getBoundingClientRect(), imageStyle: { 'object-fit': 'cover' }, hotspots: pictureHotspots(image) }
      const locator = { originalPictureSource, pictureLayers: { width: 360, height: 120, items: [
        { kind: 'ink', id: 'u1', x: .1, y: .1, width: .25, height: .3, strokeWidth: .01, opacity: 1,
          color: '#deedaa', points: [{ x: 0, y: 0 }, { x: .3, y: .2 }, { x: 1, y: 1 }] },
      ] } }
      const applied: any[] = []
      const commit = async (value: unknown) => { applied.push(value); return { status: 'applied' } }
      const options = {
        target: { report, resolved: { status: 'editable', locator } }, documentId: 'course', revision: 1,
        canvas: () => ({ snapshot: async () => ({ image: png, mask: png, width: 360, height: 120 }) }),
        selectedId: 'u1', hasMask: true, maskVersion: 1,
        onHotspots: (moves: unknown) => commit(hotspotStyleEdits(report, moves)), onStyle: commit,
        onLayers: commit, onGenerate: (value: string) => { applied.push(value) },
      }
      const ai = pictureContext(options)
      const { images, instruction } = await ai.capture()
      const frame = await createImageBitmap(new Blob([images[2].bytes]))
      ctx.drawImage(frame, 0, 0)
      const pixel = [...ctx.getImageData(1, 1, 1, 1).data]
      const rect = { id: 'h1', x: .5, y: .25, width: .3, height: .4 }
      await ai.apply({ type: 'hotspots', moves: [rect] })
      await ai.apply({ type: 'layers', changes: [{ id: 'u1', opacity: .4 }, { kind: 'text', x: .1, y: .3, text: 'Hello' }] })
      await ai.apply({ type: 'style', patch: { filters: { brightness: 1.15 }, crop: { top: .1, right: 0, bottom: .1, left: 0 } } })
      await ai.apply({ type: 'generate', prompt: '移除选区的杂物' })
      const rejected = await Promise.all([{ type: 'hotspots', moves: [{ ...rect, id: 'h2' }] },
        { type: 'hotspots', moves: [{ ...rect, selector: 'button' }] }, { type: 'style', patch: { filter: 'url(foo)' } },
        { type: 'layers', changes: [{ id: 'u2', remove: true }] }, { type: 'layers', changes: [{ id: '', remove: true }] }]
        .map(edit => ai.apply(edit).then(() => false, () => true)))
      const changed = [{ maskVersion: 2 }, { revision: 2 }, { selectedId: undefined }].every(change => {
        const next = pictureContext({ ...options, ...change })
        return ai.id === next.id && ai.version !== next.version
      })
      return { count: images.length, pixel, changed, instruction, applied, rejected }
    })
    expect(result.count).toBe(4)
    expect(result.pixel).toEqual([0, 0, 255, 255])
    expect(result.instruction).toContain('"label":"A"')
    expect(result.instruction).not.toMatch(/selector|onclick|data:image/)
    expect(result.applied).toHaveLength(4)
    expect(result.applied[0][0].patch.scale).toBe('2 2')
    expect(result.applied[1].items).toMatchObject([{ id: 'u1', opacity: .4, points: [{ x: 0, y: 0 }, { x: .3, y: .2 }, { x: 1, y: 1 }] },
      { kind: 'text', text: 'Hello', width: expect.any(Number) }])
    expect(result.applied[2]).toEqual({ filter: 'brightness(1.15)', 'clip-path': 'inset(10% 0% 10% 0%)' })
    expect(result.applied[3]).toBe('移除选区的杂物')
    expect(result.rejected).toEqual([true, true, true, true, true])
    expect(result.changed).toBe(true)
  } finally { await browser.close() }
}, 25_000)
