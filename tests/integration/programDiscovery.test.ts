// @vitest-environment node
import { existsSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { createServer } from 'vite'
import type { ProgramLocation } from '../../src/renderer/course/programDiscovery'
import { observedScene, projectLocations, visibleProgramEdits } from '../../src/renderer/course/programLocations'
import type { ComponentAuthorRecord, ComponentAuthorSpot } from '../../src/shared/contracts/component-platform/runtime'

vi.mock('../../src/renderer/composition/runtime/runtimeLightEditCommands', () => ({}))
vi.mock('../../src/renderer/store/editorStore', () => ({}))
vi.mock('../../src/renderer/course/programSections', () => ({}))

it('locates a displayed edit by its own key even when two states share a node and a label', () => {
  const saved = (baseline: string): ComponentAuthorRecord => ({
    kind: 'text', binding: { kind: 'dom', path: [{ tag: 'output', index: 0 }], baseline }, overrides: { text: 'Updated' },
  })
  const item = { id: 'a', definitionId: 'p', data: {}, authoring: { records: { first: saved('A'), second: saved('B') } } }
  const spot: ComponentAuthorSpot = {
    id: 'result', instanceId: item.id, mountGeneration: 1, kind: 'text', authorKey: 'second', bindingStatus: 'bound',
    initialValue: 'B', displayText: 'Updated', localBounds: { width: 80, height: 20, transform: [1, 0, 0, 1, 0, 0] },
  }
  expect(visibleProgramEdits(item, [
    { ...spot, authorKey: 'first', readingState: 'hidden' }, spot,
    { ...spot, authorKey: 'first', bindingStatus: 'unmounted' }, { ...spot, authorKey: 'unknown' },
    { ...spot, instanceId: 'other' }, { ...spot, displayText: 'Replaced' }, { ...spot, scope: { 'document:path': 'nested' } },
  ])).toEqual([{ id: 'field:second', kind: 'section', title: 'Updated', texts: [], stable: false,
    location: { authorKey: 'second' } }])
  expect(visibleProgramEdits(item, [{ ...spot, authorKey: 'first' }])[0]?.location).toEqual({ authorKey: 'first' })
})

const branch = `<!doctype html><body><p id="message"></p><aside id="detail"></aside>
<div id="choices"></div><footer><button id="again">Reset</button></footer>
<script>
const get = id => document.getElementById(id), options = get('choices')
function option(title, callback) {
  const button = document.createElement('button')
  button.textContent = title
  button.onclick = callback
  options.append(button)
}
function show(key) {
  options.innerHTML = ''
  get('detail').textContent = ''
  if (!key) {
    get('message').textContent = 'First decision'
    option('North', () => show('n'))
    option('South', () => show('s'))
  } else {
    get('message').textContent = key === 'n' ? 'High mountain' : 'Low valley'
    get('detail').textContent = key === 'n' ? 'Same copy' : 'Same copy'
    option('Turn left', () => finish('left'))
    option('Turn right', () => finish('right'))
  }
  function finish(direction) {
    options.innerHTML = ''
    get('message').innerHTML = '<strong>' + key + ' ' + direction + '</strong>'
  }
}
get('again').onclick = () => show('')
show('')
</script>`

const collection = `<!doctype html><body><section>
<button data-key="a">A</button><button data-key="b">B</button><button data-key="c">C</button>
</section><h2 id="card">Pick</h2><span id="progress"></span><p hidden id="summary">All visited</p>
<footer><button id="clear">Clear</button></footer><script>
const get = id => document.getElementById(id), visited = new Set()
function display(title) {
  get('card').textContent = title
  get('progress').textContent = visited.size + ' of 3'
  get('summary').hidden = visited.size < 3
}
document.querySelectorAll('[data-key]').forEach(button => button.addEventListener('click', () => {
  visited.add(button.dataset.key)
  display(button.textContent)
}))
get('clear').onclick = () => { visited.clear(); display('Pick') }
display('Pick')
</script>`

async function withEditor(run: (page: import('playwright').Page) => Promise<void>) {
  const server = await createServer({
    appType: 'custom', configFile: false, logLevel: 'error',
    cacheDir: path.resolve(process.env.AI_SCRATCH ?? 'node_modules/.vite', 'program-discovery'),
    optimizeDeps: { noDiscovery: true, include: ['acorn', 'parse5', 'css-select'] },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  })
  server.middlewares.use('/fixture', (_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(`<!doctype html><body><button id="unrelated">Editor</button><script type="module">
      import { discoverProgramLocations } from "/src/renderer/course/programDiscovery.ts"
      import { createDomAuthoring } from "/src/components/web/authoringDom.ts"
      import { authorRouteForSource, revealWebAuthorLocation } from "/src/components/web/authoringLocation.ts"
      import { prepareWebAuthoringRecordEdits as recordEdits } from "/src/components/web/authoringRecords.ts"
      import { observeCaption } from "/src/renderer/course/programReadout.ts"
      import { plotCells, plotReadings } from "/src/renderer/course/programWorkbookPlot.ts"
      import { linkedWorkbookCells } from "/src/renderer/course/programCellReadings.ts"
      import { plotColors } from "/src/renderer/course/programPlotPaint.ts"
      import { elementPaintOrigin } from "/src/player/htmlPreview/elementPaintOrigin.ts"
      Object.assign(window, { recordEdits, plotColors, elementPaintOrigin, observeCaption, plotCells, plotReadings, linkedWorkbookCells, discover: discoverProgramLocations, createDomAuthoring, authorRouteForSource, revealWebAuthorLocation })
    </script>`)
  })
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined) })
  try {
    await server.listen()
    const address = server.httpServer!.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture port')
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:' + address.port + '/fixture')
    await run(page)
  } finally {
    await browser.close()
    await server.close()
  }
}

it('uses a reversible active option for local data views and leaves side effects out of discovery', async () => {
  const panels = `<!doctype html><body><div></div><strong></strong>
    <script>window.itemsForPage = [{name:"Sky",n:7},{name:"Sea",n:5}]</script>
    <script>
      const choices = window.itemsForPage.map((item,i) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.textContent = item.name
        b.addEventListener('click', () => show(i))
        document.querySelector('div').append(b)
        return b
      })
      function show(i) {
        choices.forEach((b,j) => b.setAttribute('aria-pressed',String(i === j)))
        document.querySelector('strong').textContent = 'Score ' + window.itemsForPage[i].n
      }
      show(1)
    </script>`
  await withEditor(async page => {
    const discover = (html: string): Promise<ProgramLocation[]> => page.evaluate(source => Reflect.get(window, 'discover')(source), html)
    const views = await discover(panels)
    expect(views.map(v => [v.title, v.detail, v.stable])).toEqual([['Sea', 'Score 5', false], ['Sky', 'Score 7', false]])
    expect(views[1]?.reset.label).toBe('Sea')
    expect(await discover(panels.replace('String(i === j)', 'String(j === 1)'))).toEqual([])
    expect(await discover(panels.replace('<div></div>', '<form><div></div></form>'))).toEqual([])
    expect(await discover(panels.replace('show(i))', 'fetch("/save"))'))).toEqual([])
    expect(await discover(panels.replace('aria-pressed', 'onclick'))).toEqual([])
    expect(await discover(panels.replace('window.itemsForPage =', 'window.location ='))).toEqual([])
  })
}, 20000)

it('follows reversible choices in an isolated frame, traces real shared literals and collapses collection progress', async () => {
  await withEditor(async page => {
    const discover = (html: string): Promise<ProgramLocation[]> => page.evaluate(source => Reflect.get(window, 'discover')(source), html)
    const routes = await discover(branch)
    expect(routes.map(r => r.id)).toEqual(['start', 'start/n', 'start/s', 'start/n/left', 'start/n/right', 'start/s/left', 'start/s/right'])
    expect(routes.every(r => r.stable)).toBe(true)
    expect(routes[5]!.expected.text).toBe('s left')
    const field = routes[1]!.texts.find(t => t.text === 'Turn left')!
    expect(field.sharedWith).toEqual(['start/s'])
    expect(branch.slice(field.source!.from, field.source!.to)).toBe("'Turn left'")
    expect(routes[1]!.texts.find(t => t.text === 'Same copy')?.sharedWith).toEqual(['start/n/left', 'start/n/right'])
    expect(routes[1]!.texts.find(t => t.text === 'High mountain')).toMatchObject({ elementPath: [0], textIndex: 0 })
    const cards = await discover(collection)
    expect(cards.map(c => c.title)).toEqual(['开场', 'A', 'B', 'C', '收束'])
    expect(cards[4]!.expected.text).toBe('All visited')
    expect(cards[4]!.steps.map(s => s.label)).toEqual(['A', 'B', 'C'])
    expect(await discover(branch.replace("show('n')", "window.open('about:blank')"))).toEqual([])
    expect(await discover(branch.replace("show('n')", "fetch('/side-effect')"))).toEqual([])
    expect(await discover(branch.replace("show('')", "show('s')"))).toEqual([])
    expect(await page.locator('body').innerText()).toBe('Editor')
    expect(await page.locator('iframe').count()).toBe(0)
    const visit = await page.evaluate(async source => {
      const scenes = await Reflect.get(window, 'discover')(source) as ProgramLocation[]
      const parsed = new DOMParser().parseFromString(source, 'text/html')
      document.body.innerHTML = parsed.body.innerHTML
      const script = document.createElement('script')
      script.textContent = parsed.querySelector('script')!.textContent
      document.body.append(script)
      const dom = Reflect.get(window, 'createDomAuthoring')(document.documentElement, { records: () => ({}) })
      const state = () => [document.querySelector('#card')?.textContent, document.querySelector('#progress')?.textContent,
        document.querySelector<HTMLElement>('#summary')?.hidden]
      const buttons = document.querySelectorAll<HTMLButtonElement>('[data-key]')
      let clicks = 0
      document.addEventListener('click', () => clicks++, true)
      buttons[1]!.click()
      const current = state(), view: { restore?: () => void } = {}
      const preview = []
      for (const scene of [scenes[4], scenes[0], scenes[1]]) {
        const route = Reflect.get(window, 'authorRouteForSource')(source, scene)
        if (!await Reflect.get(window, 'revealWebAuthorLocation')({ route }, dom, view)) throw new Error('Missing preview')
        preview.push(state())
      }
      view.restore!()
      const restored = state()
      buttons[2]!.click()
      dom.dispose()
      return { current, preview, restored, after: state(), clicks }
    }, collection)
    expect(visit).toEqual({ current: ['B', '1 of 3', true],
      preview: [['C', '3 of 3', false], ['Pick', '0 of 3', true], ['A', '1 of 3', true]],
      restored: ['B', '1 of 3', true], after: ['C', '2 of 3', true], clicks: 2 })
    await page.reload()
    const result = await page.evaluate(async source => {
      const scenes = await Reflect.get(window, 'discover')(source) as ProgramLocation[]
      const parsed = new DOMParser().parseFromString(source, 'text/html')
      document.body.innerHTML = parsed.body.innerHTML
      const script = document.createElement('script')
      script.textContent = parsed.querySelector('script')!.textContent
      document.body.append(script)
      let records: Record<string, ComponentAuthorRecord> = {}
      const mount = () => Reflect.get(window, 'createDomAuthoring')(document.documentElement, { records: () => records })
      let dom = mount()
      const view: { restore?: () => void } = {}
      const go = async (scene: ProgramLocation) => {
        const route = Reflect.get(window, 'authorRouteForSource')(source, scene)
        if (!await Reflect.get(window, 'revealWebAuthorLocation')({ route }, dom, view))
          throw new Error('Could not reach ' + scene.id)
      }
      await go(scenes[1]!)
      for (const [selector, text] of [['#detail', 'North only'], ['#choices button', 'Both routes'], ['#message', 'Low valley']] as const) {
        const { authorKey, record } = dom.describe(document.querySelector(selector)!.firstChild!)
        records[authorKey] = { ...record, overrides: { text } }
      }
      dom.refresh()
      const edited = document.getElementById('detail')!.textContent
      view.restore!()
      dom.dispose()
      records = JSON.parse(JSON.stringify(records))
      dom = mount()
      const shown = []
      for (const scene of scenes.slice(1)) {
        await go(scene)
        const message = document.getElementById('message')!
        shown.push({ detail: document.getElementById('detail')!.textContent, option: document.querySelector('#choices button')?.textContent,
          baseline: dom.describe(message.querySelector('strong')?.firstChild ?? message.firstChild).record.binding.baseline })
      }
      view.restore!()
      document.querySelector<HTMLButtonElement>('#choices button')!.click()
      dom.refresh()
      const resumed = document.getElementById('detail')!.textContent
      dom.dispose()
      return { edited, resumed, records, shown }
    }, branch)
    expect(result.edited).toBe('North only')
    expect(result.resumed).toBe('North only')
    expect(result.shown.map(r => r.detail)).toEqual(['North only', 'Same copy', 'North only', 'North only', 'Same copy', 'Same copy'])
    expect(result.shown.slice(0, 2).map(r => r.option)).toEqual(['Both routes', 'Both routes'])
    expect(result.shown.slice(0, 2).map(r => r.baseline)).toEqual(['High mountain', 'Low valley'])
    const projected = projectLocations(routes, { id: 'a', definitionId: 'p', data: {}, authoring: { records: result.records } })
    expect(projected.filter(p => p.texts.includes('North only')).map(p => p.id)).toEqual(['start/n', 'start/n/left', 'start/n/right'])
    const places = projectLocations(cards, { id: 'a', definitionId: 'p', data: {} })
    const common = cards[1]!.texts.find(t => t.text === '1 of 3')!
    expect(observedScene(places, [{ kind: 'text', binding: { kind: 'dom',
      path: common.elementPath!.map(index => ({ tag: 'span', index })), baseline: common.text, textIndex: common.textIndex } }])).toBeUndefined()
    const visible = [cards[3]!, cards[4]!].flatMap(card => card.texts.map(t => ({ kind: 'text' as const,
      binding: { kind: 'dom' as const, path: t.elementPath!.map(index => ({ tag: 'p', index })), baseline: t.text, textIndex: t.textIndex } })))
    expect(observedScene(places, visible)?.title).toBe('收束')
  })
}, 20_000)

it('observes the actual workbook value behind a formatted label, ignoring an equal independent number', async () => {
  await withEditor(async page => {
    const result = await page.evaluate(async () => {
      const label = '余 4 张'
      const spot = { kind: 'text', initialValue: label, instanceId: 'live', authorKey: 'ticket',
        binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'b', index: 0, attributes: { id: 'n' } }], baseline: label, textIndex: 0 } }
      const locate = async (read: string, edit: string, neighbors = false) => {
        const instance = {
          data: { html: '<body>' + (neighbors ? '<div><b></b></div><div><b>余 5 张</b></div>' : '<b id="n"></b>') +
            '<script>const sheet=window.workbook.sheet("Theatre");' +
            'document.querySelector("b").textContent="余 "+(' + read + ')+" 张"</script>' },
          authoring: { workbookProgram: { assetId: 'a', sheet: 'Theatre', read: ['C4', 'D5'], aliases: { D5: 'D4' },
            values: JSON.stringify({ name: 'Theatre', cells: { C4: 4, D4: neighbors ? 5 : 4 } }) } },
        }
        return (await Reflect.get(window, 'observeCaption')({ instances: { live: instance }, assets: {} }, neighbors
          ? { ...spot, binding: { ...spot.binding, path: [spot.binding.path[0], { tag: 'div', index: 0 }, { tag: 'b', index: 0 }] } }
          : spot, edit,
          [{ type: 'authoring.set', instanceId: 'live', path: ['records'] }]))?.value ?? null
      }
      const ref = 'sheet.cell("D4")'
      return [await locate(ref, '余 4 席'), await locate('4', '余 4 席'), await locate(ref, '余 3 席'),
        await locate(ref + '+sheet.cell("C4")-4', '余 4 席'), await locate('4', '余 4 席', true)]
    })
    expect(result).toEqual([{ sheet: 'Theatre', cell: 'D4' }, null, null, null, null])
  })
}, 20_000)

it('keeps a unit on the displayed value across formula changes without following a static neighbor', async () => {
  await withEditor(async page => {
    const result = await page.evaluate(() => {
      const show = (id: boolean, count: number) => {
        const root = document.createElement('main')
        root.innerHTML = '<div><b' + (id ? ' id="readout"' : '') + '>余 ' + Math.min(count, 5) + ' 张</b></div><div><b>余 6 张</b></div>'
        document.body.append(root)
        const binding = { kind: 'dom', path: [{ tag: 'div', index: 0 }, { tag: 'b', index: 0,
          ...(id ? { attributes: { id: 'readout' } } : {}) }], textIndex: 0, baseline: '余 4 张' }
        const ticket = { kind: 'text', binding, overrides: { text: '余 4 席' }, workbookReading: { sheet: 'Test', cell: 'D1' } }
        const dom = Reflect.get(window, 'createDomAuthoring')(root, { records: () => ({ ticket }) })
        const labels = [...root.querySelectorAll('b')].map(el => el.textContent)
        const spot = dom.describe(root.querySelector('b')!.firstChild)
        if (id && count === 6) {
          const project = { instances: { live: { authoring: { records: { ticket } } } } }
          const updates = Reflect.get(window, 'recordEdits')(project, { ...spot, kind: ticket.kind, binding, instanceId: 'live' }, { text: '余 5 人' })
          labels.push(spot.initialValue, updates[0].value.binding.baseline, updates[0].value.overrides.text)
        }
        dom.dispose()
        root.remove()
        return labels
      }
      return [show(false, 4), show(false, 6), show(true, 6)]
    })
    expect(result).toEqual([['余 4 席', '余 6 张'], ['余 5 张', '余 6 张'], ['余 5 席', '余 6 张', '余 5 席', '余 5 张', '余 5 人']])
  })
}, 20_000)

it('compares loaded plot styles against the published cells and opens by current address', async () => {
  await withEditor(async page => {
    const actual = await page.evaluate(async () => {
      const values = JSON.stringify({ name: 'Now', originalName: 'First', cells: { B2: 20, G2: 20 } })
      const instance = {
        data: { html: `<body><div id="line"></div><b></b><b></b><i></i>
          <script>
            const data = window.workbook.sheet('First')
            const line = document.getElementById('line')
            line.style.left = data.cell('G2') + '%'
            for (const copy of document.querySelectorAll('b')) copy.style.width = data.cell('B2') + 'px'
            document.querySelector('i').style.top = '20%'
            addEventListener('load', () => line.style.left = data.cell('B2') + '%')
          </script>` },
        authoring: { workbookProgram: { assetId: 'source', sheet: 'Now', sheetAlias: 'First',
          read: ['B3', 'G2'], aliases: { B3: 'B2' }, values } },
      }
      const cells = Reflect.get(window, 'linkedWorkbookCells')({ assets: {} }, instance)
      const compare = () => Reflect.get(window, 'plotReadings')(instance, cells, new AbortController().signal)
      const result = await compare()
      const locate = Reflect.get(window, 'plotCells')
      const first = [...result.keys()][0]
      const selected = locate(first, result, cells)
      const moved = (path: string, ref: string) => {
        const key = JSON.stringify({ path, style: JSON.stringify(['left', '21%']) })
        return locate(first, new Map([[key, [ref]]]), cells, selected).map((cell: {address: string}) => cell.address)
      }
      const path = JSON.parse(first).path
      const follow = [moved(path, 'Now!B3'), moved(path, 'Now!G2'), moved('other', 'Now!B3')]
      return { follow, effects: [...result], reused: result === await compare(), frames: window.frames.length,
        intact: values === instance.authoring.workbookProgram.values }
    })
    const line = JSON.stringify({ path: JSON.stringify([['div', 'line', '']]), style: JSON.stringify(['left', '20%']) })
    expect(actual).toEqual({ follow: [['Now!B3'], [], []], effects: [[line, ['Now!B3']]], reused: true, frames: 0, intact: true })
  })
}, 20_000)

it('edits a shared border at the active rule, leaving equal colors and dimensions alone', async () => {
  await withEditor(async page => {
    const result = await page.evaluate(() => {
      const rules = '.tick{border-left:2px dashed #fff5d9!important}.key{border-left:2px dashed #fff5d9}'
        + '@media(max-width:500px){.tick{height:34px}}'
      const source = (css: string) => '<style>' + css + '</style><i class="key"></i><b class="tick"></b><b class="tick"></b>'
      const html = source(rules)
      const node = document.createElement('section')
      node.innerHTML = html
      document.body.appendChild(node)
      const paint = () => Reflect.get(window, 'elementPaintOrigin')(node.querySelector('.tick'), true).map((ink: { selector: string }) =>
        ({ ...ink, count: node.querySelectorAll(ink.selector).length }))
      const read = Reflect.get(window, 'plotColors')
      const hits = paint()
      const choice = read(html, hits)[0]
      const next = choice.change('#ff0000')
      const replaced = read(source(rules.replace('fff5d9', '666666')), hits)
      const repeated = read(source(rules + '@media(max-width:500px){.tick{border-left:2px dashed #fff5d9!important}}'), hits)
      const local = source(rules + 'section .tick:first-of-type{border-left-color:#fff5d9!important}')
      node.innerHTML = local
      const same = read(local, paint()).length
      const overrides = [
        'section .tick:first-of-type{--tint:#fff5d9;border-left:2px dashed var(--tint)!important}',
        'section .tick:first-of-type{border-left-color:var(--tint,#fff5d9)!important}',
        '@layer mark {section .tick:first-of-type{border-left-color:#fff5d9!important}}',
      ].map(extra => {
        const css = source(rules + extra)
        node.innerHTML = css
        const color = read(css, paint())[0]
        if (!color) return true
        node.innerHTML = color.change('#00ff00')
        return getComputedStyle(node.querySelector('.tick')!).borderLeftColor === 'rgb(0, 255, 0)'
      })
      node.innerHTML = next
      const values = [...node.querySelectorAll('i,b')].map(el => getComputedStyle(el).borderLeft)
      return { count: choice.count, same, overrides, values, repeated: repeated.length, replaced: replaced.length, editedAgain: read(next, paint()).length }
    })
    expect(result).toEqual({ count: 2, same: 0, overrides: [true, true, true], replaced: 0, repeated: 0, editedAgain: 1, values: [
      '2px dashed rgb(255, 245, 217)', '2px dashed rgb(255, 0, 0)', '2px dashed rgb(255, 0, 0)',
    ] })
  })
}, 20_000)
