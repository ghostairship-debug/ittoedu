// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { compileDelivery } from '../../src/core/delivery'
import { launchTestChromium } from '../helpers/launchTestChromium'

const SPACE_HTML = '<!doctype html><html lang="zh"><head><style>.step { width:800px;height:450px;background:#eee } h2 { color:navy }</style></head><body><main id="impress"><!--作者注释--><section id="a" class="step" data-x="0" data-y="0"><h2>起点 &amp; 问题</h2><p class="fragment">观察</p><p class="fragment">解释</p></section><section id="b" class="step" data-x="1200" data-y="200" data-scale="2" data-rotate="30"><h2>结论</h2><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="5"></circle></svg></section><aside id="scenery" data-x="400" data-y="500" style="width:100px;height:100px">布景</aside></main></body></html>'


it('keeps a scripted spatial page whole and plays its scale, rotation and fragments from the reopened archive', async () => {
  const source = SPACE_HTML.replace('</main>', `<button>继续</button></main>
    <script>
      const card = document.getElementById('b')
      card.style.transform = 'translate(' + card.dataset.x + 'px,' + card.dataset.y + 'px) rotate(' + card.dataset.rotate + 'deg) scale(' + card.dataset.scale + ')'
      const steps = [...document.querySelectorAll('.fragment')]
      steps.forEach(node => node.hidden = true)
      document.querySelector('button').onclick = () => steps.shift().hidden = false
    </script>`)
  const entry = 'spaces/旅程.html'
  const model = createGlxModel({ title: '旅程', entry, files: { [entry]: Buffer.from(source) } })
  const project = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
  expect(project.files[entry]).toBe(source)
  expect(project.canvas).toMatchObject({ blocks: [], cameras: [] })
  const { html } = await compileDelivery(project)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(4000)
    await page.setContent(html)
    expect(await page.locator('#a h2').textContent()).toBe('起点 & 问题')
    const transform = await page.locator('#b').evaluate(el => {
      const matrix = new DOMMatrix(getComputedStyle(el).transform)
      return { x: matrix.e, y: matrix.f, scale: Math.hypot(matrix.a, matrix.b), angle: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI }
    })
    expect(transform).toMatchObject({ x: 1200, y: 200 })
    expect(transform.scale).toBeCloseTo(2)
    expect(transform.angle).toBeCloseTo(30)
    expect(await page.locator('.fragment:visible').count()).toBe(0)
    await page.getByRole('button').click()
    expect(await page.locator('.fragment:visible').allTextContents()).toEqual(['观察'])
    await page.getByRole('button').click()
    expect(await page.locator('.fragment:visible').allTextContents()).toEqual(['观察', '解释'])
  } finally { await browser.close() }
})

function spatialProject() {
  const model = createGlxModel({ title: '旅程', entry: 'map.html', files: {
    'map.html': Buffer.from('<main>空间旅程</main>'),
    'cards/a.html': Buffer.from('<h2>起点</h2><details><summary>说明</summary>观察和解释</details>'),
    'cards/b.html': Buffer.from('<h2>结论</h2>'),
    'scene.html': Buffer.from('<aside>布景</aside>'),
  } })
  const session = new ProjectEditSession(modelToProjectData(model))
  session.edit({ operationId: 'scene', expectedRevision: 0, operations: [
    { op: 'block.place', block: { id: 'scene', pageId: 'start', path: 'scene.html', frame: { x: 400, y: 500, w: 100, h: 100, z: 0 } } },
  ] })
  async function reopen() {
    const archived = projectDataToGlxModel(session.snapshot(), model)
    return modelToProjectData(await readGlxModel(await createGlxBytes(archived)))
  }
  function addStops() {
    session.edit({ operationId: 'stops', expectedRevision: session.revision, operations: ['a', 'b'].flatMap((id, index) => [
      { op: 'block.place' as const, block: { id, pageId: 'start', path: 'cards/' + id + '.html',
        frame: { x: index * 1200, y: index * 200, w: 800, h: 450, z: 1 } } },
      { op: 'camera.add' as const, camera: { id: 'stop-' + id, pageId: 'start', name: id, blockId: id } },
    ]) })
  }
  return { session, reopen, addStops }
}

it('saves scenery on its own without inventing a camera', async () => {
  const { reopen } = spatialProject()
  const data = await reopen()
  expect(data.canvas.cameras).toEqual([])
  expect(data.canvas.blocks).toMatchObject([{ id: 'scene', frame: { x: 400, y: 500, w: 100, h: 100 } }])
  expect((await compileDelivery(data)).html).toContain('布景')
})

it('reorders camera stops independently of the cards and leaves removed stops as scenery', async () => {
  const { session, reopen, addStops } = spatialProject()
  addStops()
  const cards = session.snapshot().canvas.blocks
  session.edit({ operationId: 'reorder', expectedRevision: session.revision, operations: [
    { op: 'camera.update', cameraId: 'stop-b', index: 0, patch: { name: '先看结论' } },
  ] })
  const ordered = await reopen()
  expect(ordered.canvas.cameras).toMatchObject([
    { id: 'stop-b', blockId: 'b', name: '先看结论' }, { id: 'stop-a', blockId: 'a' },
  ])
  expect(ordered.canvas.blocks).toEqual(cards)
  session.edit({ operationId: 'remove', expectedRevision: session.revision, operations: [
    { op: 'camera.remove', cameraId: 'stop-a' },
  ] })
  const result = await reopen()
  expect(result.canvas.cameras).toEqual(ordered.canvas.cameras.slice(0, 1))
  expect(result.canvas.blocks).toEqual(cards)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().canvas.cameras).toEqual(ordered.canvas.cameras)
})

it('retains the followed card and unrelated scenery through geometry and subtree changes', async () => {
  const { session, reopen, addStops } = spatialProject()
  addStops()
  const initial = session.snapshot()
  session.edit({ operationId: 'geometry', expectedRevision: session.revision, operations: [
    { op: 'block.move', blockId: 'a', x: 215, y: 160, z: 3 },
    { op: 'block.resize', blockId: 'a', w: 960, h: 540 },
  ] })
  const patch = await executeGlxSourceTool(session, { name: 'file.patch', input: {
    source: 'project', path: 'cards/a.html', oldText: '观察和解释', newText: '比较后解释',
  } })
  expect(patch).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const data = await reopen()
  expect(data.canvas.blocks.find(block => block.id === 'a')).toMatchObject({
    path: 'cards/a.html', frame: { x: 215, y: 160, w: 960, h: 540, z: 3 },
  })
  expect(data.canvas.blocks.filter(block => block.id !== 'a')).toEqual(initial.canvas.blocks.filter(block => block.id !== 'a'))
  expect(data.canvas.cameras).toEqual(initial.canvas.cameras)
  expect(data.files).toEqual({ ...initial.files, 'cards/a.html': '<h2>起点</h2><details><summary>说明</summary>比较后解释</details>' })
  expect(() => session.edit({ operationId: 'invalid', expectedRevision: session.revision, operations: [
    { op: 'block.move', blockId: 'a', x: NaN, y: 0 },
  ] })).toThrow()
  expect(session.snapshot().canvas).toEqual(data.canvas)
})
