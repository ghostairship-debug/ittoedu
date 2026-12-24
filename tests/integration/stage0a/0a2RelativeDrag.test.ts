// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { domAuthoringFactorySource, type createDomAuthoring } from '../../../src/shared/html/preview/authoringDom'
import { patchHtmlAuthoringRecords } from '../../../src/shared/html/htmlAuthoringRecords'
import { LocalAuthorTransformGesture } from '../../../src/shared/html/authorTransform'
import { glxEditorBridgeScript } from '../../../src/shared/html/v2/glxEditorBridge'
import { editorHit, moveHits } from '../../../src/renderer/glx/glxSourceEditing'

// Keep the two labels and button hit area of the floor plan together.
const source = `<!doctype html><style>
  .map { position: relative; width: 575px; height: 100vh }
  .desk { position:absolute; right:11%; top:20% }
  @media(max-width:720px) { .desk { right:40% } }
  .desk > * { position: static; display: block }
  @keyframes pulse { to { opacity: .8 } }
</style><div class="map" aria-label="Hall">
  <button class="zone desk" data-slot="2" aria-label="Desk"
    style="display:flex;transform:rotate(3deg);animation:pulse 2s infinite">
    <b id="ta">Desk</b><small id="taW">42 cm</small><span></span>
  </button>
</div>`

it('moves a spaced heading and its live inline readout as one box, leaving independent links alone', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline:true })
    for (const display of ['flex','grid']) {
      const html = `<!doctype html><style>
        h3{display:${display};justify-content:space-between;grid-template-columns:auto auto;margin:90px 0 12px}
      </style><main>
        <h3>Available seats <output id="total">12</output></h3>
        <button onclick="document.querySelector('#total').value='11'">Book</button>
        <h3>Details <a href="#total">Read</a></h3>
      </main>`
      await page.setContent(html)
      const {key,record,geometry,other} = await page.evaluate(factory => {
        const create = new Function('return ' + factory)() as typeof createDomAuthoring
        const author = create(document.documentElement,{records:()=>({})})
        try {
          const rect = document.querySelector('h3')!.getBoundingClientRect()
          const hit = author.hit(rect.x+rect.width*.6,rect.y+rect.height/2)!
          const other = author.geometry(document.querySelector('h3:last-child')!.firstChild!)?.textBlock
          return {key:hit.authorKey,record:hit.record,geometry:author.geometry(hit.node)!,other}
        } finally { author.dispose() }
      }, domAuthoringFactorySource())
      expect(geometry.textBlock).toBeDefined()
      expect(other).toBeUndefined()
      const gesture = new LocalAuthorTransformGesture({ kind:record.kind, mode:'drag', geometry,
        rootToSurface:[1,0,0,1,0,0],surfaceToPointer:[1,0,0,1,0,0],pointer:{x:0,y:0} })
      const moved = gesture.update({x:7,y:-36}).geometry
      const saved = patchHtmlAuthoringRecords(html,{[key]:{...record,overrides:{geometry:moved}}})
      const positions = () => page.locator('h3,output,button').evaluateAll(nodes => nodes.map(node => {
        const { x,y } = node.getBoundingClientRect()
        return [x,y]
      }))
      const before = await positions()
      await page.setContent(saved)
      expect(await positions()).toEqual(before.map(([x,y],i) => i < 2 ? [x+7,y-36] : [x,y]))
      await page.getByRole('button',{name:'Book'}).click()
      expect(await page.locator('output').textContent()).toBe('11')
    }
  } finally { await browser.close() }
})

it('preserves responsive anchors but adds the same local displacement in HTML and GLX at every width', async () => {
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    await page.setContent(source)
    const { key, record, geometry } = await page.evaluate(factory => {
      const create = new Function('return ' + factory)() as typeof createDomAuthoring
      const author = create(document.body, { records: () => ({}) })
      try {
        const item = author.describe(document.querySelector('#ta')!.firstChild!)!
        return { key: item.authorKey, record: item.record, geometry: author.geometry(item.node)! }
      } finally { author.dispose() }
    }, domAuthoringFactorySource())
    const basis = geometry.textBlock ?? geometry.control!
    expect(basis.width).toBe(575)
    expect(basis.height).toBe(page.viewportSize()!.height)
    const gesture = new LocalAuthorTransformGesture({ kind: record.kind, mode: 'drag', geometry,
      rootToSurface: [1, 0, 0, 1, 0, 0], surfaceToPointer: [1, 0, 0, 1, 0, 0], pointer: { x: 0, y: 0 } })
    const moved = gesture.update({ x: -10, y: -41 }).geometry
    expect(moved).toMatchObject({ translateX: -10, translateY: -41 })
    expect(moved).not.toHaveProperty('fractionX')
    expect(moved).not.toHaveProperty('fractionY')
    const html = patchHtmlAuthoringRecords(source, { [key]: { ...record, overrides: { geometry: moved } } }, { drag: { key, basis } })
    await page.addScriptTag({ content: glxEditorBridgeScript(source) })
    const hit = editorHit.parse(await page.evaluate(() => new Promise(resolve => {
      const rect = document.querySelector('#ta')!.getBoundingClientRect()
      window.addEventListener('message', function receive({ data }) {
        if (data?.request === 1 && data.type !== 'glx.edit.activate') {
          window.removeEventListener('message', receive)
          resolve(data)
        }
      })
      window.postMessage({ type: 'glx.edit.activate', request: 1,
        x: (rect.x + rect.width / 2) / innerWidth, y: (rect.y + rect.height / 2) / innerHeight }, '*')
    })))
    expect(hit.basis).toMatchObject({ width: 575, insets: { right: '11%' } })
    const glx = moveHits(source, [hit], -10, -41)
    const positions = async (markup: string) => {
      await page.setContent(markup)
      const results = []
      for (const width of [575, 1150]) {
        await page.setViewportSize({ width, height: width - 100 })
        results.push(await page.evaluate(width => {
          document.querySelector<HTMLElement>('.map')!.style.width = width + 'px'
          const target = document.querySelector('button')!
          const { x, y, width: w, height: h } = target.getBoundingClientRect()
          if (!target.contains(document.elementFromPoint(x + w / 2, y + h / 2))) throw new Error('点击热区已偏离按钮')
          return { x, y, right: getComputedStyle(target).right, transform: target.style.transform, animation: target.getAnimations().length }
        }, width))
      }
      return results
    }
    const before = await positions(source)
    for (const edited of [html, glx]) {
      const after = await positions(edited)
      after.forEach(({ x, y, right, transform, animation }, i) => {
        expect(right).toBe(before[i]!.right)
        expect(x - before[i]!.x).toBeCloseTo(-10, 1)
        expect(y - before[i]!.y).toBeCloseTo(-41, 1)
        expect(transform).toBe('rotate(3deg)')
        expect(animation).toBe(1)
      })
    }
  } finally { await browser.close() }
})
