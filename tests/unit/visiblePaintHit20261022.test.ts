// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Browser, Page } from 'playwright'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { build } from 'esbuild'
import { authorInlineGraphic } from '../../src/shared/html/inlineGraphic'

let browser: Browser, page: Page, script: string
beforeAll(async () => {
  browser = await launchTestChromium()
  page = await browser.newPage()
  const bundle = await build({ stdin: { contents: `export { componentPaintStack } from './src/shared/html/preview/paintHit';
    export { createDomAuthoring, domAuthoringFactorySource } from './src/shared/html/preview/authoringDom';
    export { createNestedDomAuthoring } from './src/shared/html/preview/nestedAuthoringDom';
    `, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', globalName: 'HitLab' })
  script = bundle.outputFiles[0].text
})
afterAll(async () => { await browser?.close() })
async function html(source: string) {
  await page.goto('about:blank'); await page.setContent(`<style>html,body{margin:0}.box{position:absolute;left:20px;top:20px;width:240px;height:120px}</style>${source}`)
  await page.addScriptTag({ content: script })
}

it('picks the cropped illustration, photo, control label and vector part separately, then restores the right crop', async () => {
  await html(`<style>button{display:inline-flex;align-items:center;gap:10px}
    .clip{display:block;overflow:hidden;border-radius:50%;width:60px;height:60px}
    .sheet{display:block;width:180px;height:180px;background:linear-gradient(teal,gold)}
    .dot{width:40px;height:40px;background:coral;border-radius:50%}</style>
    <button id="a"><span class="clip"><i class="sheet" aria-hidden="true"></i></span><b>第一组</b></button>
    <button id="b"><span class="clip"><i class="sheet"></i></span><b>第二组</b></button>
    <button id="c"><img alt="" width="60" height="60" src="icon.png"><b>开始</b></button>
    <div class="dot"></div><svg width="120" height="80"><circle cx="38" cy="40" r="24" fill="teal"/></svg>
    <button><svg id="badge" width="60" height="60" aria-hidden="true"><path d="M0,0 H60 V60 H0 Z"/></svg><b>继续</b></button>`)
  const result = await page.evaluate(() => {
    const lab = (window as any).HitLab
    const factory = new Function('return ' + lab.domAuthoringFactorySource())()
    const saved: Record<string, unknown> = {}
    const author = factory(document.documentElement, { records: () => saved, inlineGraphics: true })
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
    const pick = (selector: string) => {
      const b = box(selector)
      return author.hit(b.x + b.width / 2, b.y + b.height / 2)
    }
    const crop = pick('#b .clip'), photo = pick('#c img')
    const text = pick('#c b')
    const targets = [crop?.node.className, photo?.node.localName, text?.initialValue,
      !!author.geometry(text.node)?.control, pick('.dot')?.node.className, pick('circle')?.node.localName, pick('#badge path')?.node.id]
    const left = () => ['#a .clip','#b .clip','#b .sheet','#b b','#b'].map(s => box(s).left)
    const before = left()
    saved[crop.authorKey] = { ...crop.record, overrides: { geometry: { translateX: 13 } } }
    author.dispose()
    const playback = new Function('return ' + lab.domAuthoringFactorySource(true, 'playback'))()(
      document.documentElement, { records: () => saved })
    playback.refresh()
    const delta = left().map((x, i) => x - before[i]!)
    playback.dispose()
    return { targets, delta }
  })
  expect(result.targets).toEqual(['clip', 'img', '开始', true, 'dot', 'circle', 'badge'])
  expect(result.delta).toEqual([0,13,13,0,0])
})

it('reads foreground paint rather than pointer-event eligibility and reveals the field when the cover leaves', async () => {
  await html(`<p class="box" style="margin:0;font:30px sans-serif">Visible later</p><div id="cover" class="box" style="background:white;pointer-events:none!important"></div>`)
  const result = await page.evaluate(() => {
    const lab = (window as any).HitLab, original = document.documentElement.outerHTML
    const factory = new Function(`return ${lab.domAuthoringFactorySource()}`)(), author = factory(document.documentElement, { records: () => ({}) })
    const hidden = author.hit(50, 35), front = lab.componentPaintStack(document.documentElement, 50, 35)[0].id
    const restored = document.documentElement.outerHTML === original && document.adoptedStyleSheets.length === 0
    document.getElementById('cover')!.style.display = 'none'
    const shown = author.hit(50, 35)?.initialValue; author.dispose()
    return { hidden: Boolean(hidden), front, restored, shown }
  })
  expect(result).toEqual({ hidden: false, front: 'cover', restored: true, shown: 'Visible later' })
})

it('reaches photos and gradient lettering through the clear parts of decorations', async () => {
  await html('<img id="photo" class="box" src="stage.png"><div class="box" style="pointer-events:none;background:linear-gradient(black,transparent 20%,transparent 75%,black)"></div>' +
    '<style>footer::after{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(circle at 0 50%,black 6px,transparent 8px),radial-gradient(circle at 100% 50%,black 6px,transparent 8px)}</style>' +
    '<footer class="box" style="top:170px;position:relative;background:gold"><span style="font:32px sans-serif;background:linear-gradient(gold,brown);background-clip:text;-webkit-text-fill-color:transparent">Evening</span></footer>')
  const result = await page.evaluate(() => {
    const lab = (window as any).HitLab
    const author = new Function('return ' + lab.domAuthoringFactorySource())()(document.documentElement, { records: () => ({}) })
    const image = (y: number) => author.hit(90, y)?.node?.id === 'photo'
    const hits = [image(24), image(80), image(135), author.hit(45, 188)?.initialValue]
    author.dispose()
    return hits
  })
  expect(result).toEqual([false, true, false, 'Evening'])
})

it('picks a picture under a directional fade and transparent hotspot but keeps its visible label and playback click', async () => {
  await html(`<style>
    button,.box:before{position:absolute;inset:0;width:100%;height:100%}
    .box:before{content:"";pointer-events:none;background:linear-gradient(to right,#fff 0%,#fff6 10%,transparent 25%)}
    img{display:block;width:100%;height:100%;pointer-events:none}button{border:0;padding:0;background:none}
    b{position:absolute;bottom:5px;left:100px;width:40px;height:24px;background:teal}
  </style><div class="box"><img alt="校园"><button onclick="this.dataset.hit='yes'"><b>A</b></button></div>`)
  const result = await page.evaluate(() => {
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => ({}), inlineGraphics: 'frame' })
    const picture = document.querySelector('img')!
    const hit = (x: number) => author.hit(x, 80)?.node === picture
    const result = [author.painted(picture), hit(22), hit(62), hit(140), author.hit(140, 120)?.initialValue]
    author.dispose()
    return result
  })
  expect(result).toEqual([true, false, true, true, 'A'])
  await page.mouse.click(140, 80)
  expect(await page.locator('button').getAttribute('data-hit')).toBe('yes')
})

it('discovers a hollow SVG and a mixed drawing once each, keeping plain SVG captions editable', async () => {
  await html(`<div class="box"><svg id="ring" width="64" height="64" aria-hidden="true" style="pointer-events:none">
    <circle cx="32" cy="32" r="24" fill="none" stroke="teal" stroke-width="4"/></svg>
    <svg id="badge" width="140" height="64"><g><rect width="140" height="64" fill="gold"/>
      <text x="10" y="34">Start</text></g></svg></div>
    <svg x="0" style="position:absolute;top:180px" width="140" height="50"><text x="0" y="24">Editable</text></svg>`)
  const hits = await page.evaluate(() => {
    const factory = new Function('return ' + (window as any).HitLab.domAuthoringFactorySource())()
    const author = factory(document.documentElement, { records: () => ({}), inlineGraphics: 'frame' })
    const ring = document.getElementById('ring')!
    const result = [author.painted(ring), author.hit(76, 52)?.node.id, author.hit(104, 49)?.node.id, author.hit(180, 28)?.node.id,
      author.targets().map((node: HTMLElement | Text) => node instanceof Text ? node.data : node.id)]
    author.dispose()
    return result
  })
  expect(hits).toEqual([true, 'ring', 'badge', 'badge', ['ring', 'badge', 'Editable']])
})

it('uses the displayed PNG pixel for pointer picks and keeps linked images clickable inside a hole', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAPElEQVR4AayPwQkAMAgDW2fqCB2qI3QoR3AnfUXEh34UghAuhND9opVoNecAv7OjkHMARv6DQF6CqrbCAAAA//840CY7AAAABklEQVQDAAp2JMma8wRaAAAAAElFTkSuQmCC'
  await html(`<button class="box">港湾</button><img id="photo" class="box" style="object-fit:contain;object-position:0% 50%;transform:rotate(180deg)" src="${png}">
    <a href="#more"><img id="link" class="box" style="left:300px" src="${png}"></a><output></output>`)
  await page.evaluate(async () => {
    await Promise.all([...document.images].map(image => image.decode()))
    const lab = Reflect.get(window, 'HitLab')
    const author = new Function('return ' + lab.domAuthoringFactorySource())()(document.documentElement, { records: () => ({}) })
    document.addEventListener('pointerdown', e => {
      const picked = author.hit(e.clientX, e.clientY)
      document.querySelector('output')!.textContent = picked?.node?.id || picked?.initialValue || ''
    })
  })
  for (const [x, owner] of [[60, '港湾'], [156, 'photo'], [200, '港湾'], [420, 'link']] as const) {
    await page.mouse.click(x, 80)
    expect(await page.locator('output').textContent()).toBe(owner)
  }
})

it('keeps visible decoration selectable but exposes the page through clear pixels of a passive canvas', async () => {
  await html(`<canvas class="box" aria-hidden="true" width="480" height="240" style="pointer-events:none"></canvas>`)
  const result = await page.evaluate(() => {
    const canvas = document.querySelector('canvas')!, ctx = canvas.getContext('2d')!
    const hit = (x: number) => (window as any).HitLab.componentPaintStack(document.documentElement, x, 60).includes(canvas)
    ctx.fillStyle = 'rgba(0,0,100,.08)'
    ctx.fillRect(240, 0, 240, 240)
    const clear = hit(80), painted = hit(200)
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => ({}) })
    const batched = [80, 200].map(x => author.paintedElementAt(x, 60) === canvas)
    author.dispose()
    ctx.clearRect(0, 0, 480, 240)
    const erased = hit(200)
    canvas.style.background = 'white'
    const background = hit(80)
    canvas.style.background = 'transparent'
    canvas.style.pointerEvents = 'auto'
    const interactive = hit(80)
    canvas.style.pointerEvents = 'none'
    canvas.style.borderLeft = '120px solid transparent'
    ctx.fillRect(0, 0, 50, 240)
    const bordered = hit(150)
    return { clear, painted, erased, background, interactive, batched, bordered }
  })
  expect(result).toEqual({ clear: false, painted: true, erased: false, background: true, interactive: true, batched: [false, true], bordered: true })
})

it('moves a live canvas under layered print grain and leaves SVG text independently addressable', async () => {
  await html(`<style>body::after,.sheet::after{content:'';position:absolute;inset:0;pointer-events:none;background:gray;opacity:.07;mix-blend-mode:multiply}
    body::after{position:fixed;z-index:8}.sheet{transform:rotate(-2deg);background:white}canvas{display:block;background:navy}
    .sheet::before{content:'';position:absolute;top:0;left:25%;width:40%;height:8%;transform:rotate(6deg);background:tan}</style>
    <div class="sheet box"><canvas id="picture" width="210" height="110" aria-label="三色"></canvas></div>
    <svg id="seat" style="margin-left:350px" width="170" height="115"><rect width="170" height="115"/>
      <text x="85" y="90" text-anchor="middle" fill="white">靠窗</text></svg>`)
  const observed = await page.evaluate(() => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    const records: Record<string, unknown> = {}
    const adapter = factory(document.documentElement, { records: () => records, inlineGraphics: true })
    const seat = adapter.hit(380,30), word = adapter.hit(435,85), image = adapter.hit(95,60)
    const picture = document.querySelector('canvas')!
    const context = picture.getContext('2d')!, start = picture.getBoundingClientRect().x
    context.fillRect(0,0,1,1)
    for (const graphic of [seat,image]) records[graphic.authorKey] = { ...graphic.record, overrides: { geometry: { translateX:18 } } }
    picture.setAttribute('aria-label','单色')
    adapter.refresh()
    const result = { word: word.initialValue, canvas: image.node.localName, svg: seat.node.localName,
      dx: picture.getBoundingClientRect().x-start, content: context.getImageData(0,0,1,1).data[3],
      width: adapter.geometry(seat.node).frame.width, labelDx: adapter.hit(453,85).initialValue }
    adapter.dispose()
    return result
  })
  expect(observed.dx).toBeCloseTo(18,1)
  expect(observed).toMatchObject({word:'靠窗',canvas:'canvas',svg:'svg',content:255,width:170,labelDx:'靠窗'})
})

it('lets the author reach text and a picture through translucent stops on a fixed page texture', async () => {
  await html(`<style>body{background:ivory;min-height:100vh}
    body:before{content:"";position:fixed;inset:0;z-index:4;pointer-events:none;mix-blend-mode:multiply;
      background:repeating-linear-gradient(90deg,#9e703008 0 1px,transparent 1px 4px),repeating-linear-gradient(#98601107 0 1px,transparent 1px 3px)}
    body.opaque:before{background:linear-gradient(black,blue)}</style>
    <h1 style="margin:0">巷口的<br><span>小策展人</span></h1><img width="120" height="120" alt="晾衣绳">`)
  const actual = await page.evaluate(() => {
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => ({}) })
    const title = document.querySelector('h1')!, image = document.querySelector('img')!
    const read = () => [author.hit(16, 18)?.node === title.firstChild, author.hit(60, image.y + 60)?.node === image]
    const visible = read()
    document.body.classList.add('opaque')
    const opaque = read()
    author.dispose()
    return { visible, opaque }
  })
  expect(actual).toEqual({ visible: [true,true], opaque: [false,false] })
})

it('can pick an image below a printed texture without picking through the frame or a solid cover', async () => {
  await html(`<style>.frame{transform:rotate(-4deg);filter:drop-shadow(2px 6px 1px #1113)}
    .frame:before{content:"";position:absolute;top:-5px;left:-10%;width:120%;height:10px;background:brown;box-shadow:inset 0 3px #c7894e;z-index:1}
    .frame:after{content:"";position:absolute;inset:0 0 4%;pointer-events:none;background:
      repeating-linear-gradient(90deg,#fff2 0 1px,transparent 1px 3px),repeating-linear-gradient(0deg,#112e311c 0 1px,transparent 1px 4px)}
    .frame.cover:after{background:linear-gradient(blue,red)}</style>
    <div class="box frame"><img width="240" height="120" id="picture" alt="图案" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"></div>`)
  const result = await page.evaluate(() => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    const author = factory(document.documentElement, { records: () => ({}) })
    const image = document.querySelector('img')!, frame = image.parentElement!
    const selected = author.hit(140, 80)?.node === image
    const visible = author.painted(image)
    const rail = author.paintedElementAt(140, 22) === frame
    frame.classList.add('cover')
    const covered = author.paintedElementAt(140, 80) === frame
    author.dispose()
    return { selected, visible, rail, covered }
  })
  expect(result).toEqual({ selected: true, visible: true, rail: true, covered: true })
})

it('honours empty-content pseudo covers, transparent text and open shadow foregrounds', async () => {
  await html(`<style>#cover::before{content:"";position:absolute;inset:0;background:#fff;pointer-events:none!important}</style>
    <p class="box" style="margin:0;font:30px sans-serif">Behind</p><div id="cover" class="box"></div><span id="ghost" style="position:absolute;left:320px;top:20px;color:transparent">Invisible</span><div id="shadow" style="position:absolute;left:20px;top:200px"></div>`)
  const result = await page.evaluate(() => {
    const lab = (window as any).HitLab, shadow = document.getElementById('shadow')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<span style="font:30px sans-serif">Shadow text</span>'
    const author = lab.createDomAuthoring(document.documentElement, { records: () => ({}) })
    const result = { covered: Boolean(author.hit(50, 35)), ghost: Boolean(author.hit(325, 25)), shadow: author.hit(40, 210)?.initialValue }
    author.dispose(); return result
  })
  expect(result).toEqual({ covered: false, ghost: false, shadow: 'Shadow text' })
  await html(`<style>#owner::after{content:"";position:absolute;inset:0;background:white;z-index:99;pointer-events:none!important}</style><div id="owner" class="box"><p id="hidden">Covered</p></div>`)
  expect(await page.evaluate(() => (window as any).HitLab.componentPaintStack(document.documentElement, 40, 45)[0]?.id)).toBe('owner')
})

it('descends only into the visible nested document', async () => {
  await html(`<iframe id="child" class="box" style="border:0" srcdoc="<p style='margin:0;font:30px sans-serif'>Nested</p>"></iframe><div id="cover" class="box" style="background:#fff;pointer-events:none"></div>`)
  await page.locator('iframe').contentFrame().locator('p').waitFor()
  const result = await page.evaluate(() => {
    const lab = (window as any).HitLab, author = lab.createNestedDomAuthoring(document.documentElement, lab.createDomAuthoring, { records: () => ({}) })
    const covered = Boolean(author.hit(40, 35)); document.getElementById('cover')!.style.display = 'none'
    const shown = author.hit(40, 35)?.initialValue; author.dispose(); return { covered, shown }
  })
  expect(result).toEqual({ covered: false, shown: 'Nested' })
})

it.each([0, 13])('hits through a hollow frame inset by %i px while retaining its painted edges and opaque foreground', async inset => {
  await html(`<style>#stage {background:navy;transform:scale(.8);transform-origin:top left}
    #stage::after {content:'';position:absolute;inset:${inset}px;pointer-events:none;border:5px solid red;box-shadow:inset 0 0 24px #081f4233}
    #stage.cover::after {background:white}</style>
    <div class="box" id="stage"><svg width="240" height="120"><rect width="240" height="120"/>
      <text x="120" y="70" text-anchor="middle" fill="white">距离 45 米</text></svg></div>`)
  const result = await page.evaluate(inset => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    const author = factory(document.documentElement, { records: () => ({}) })
    const field = document.querySelector('text')!, stage = document.getElementById('stage')!
    const rect = field.getBoundingClientRect(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    const edge = author.paintedElementAt(21 + .8 * inset, y)?.id
    const hit = author.hit(x, y)?.initialValue, visible = author.painted(field.firstChild!)
    stage.className = 'box cover'
    const covered = author.hit(x, y)?.initialValue, hidden = !author.painted(field.firstChild!)
    author.dispose(); return { edge, hit, visible, covered, hidden }
  }, inset)
  expect(result).toEqual({ edge: 'stage', hit: '距离 45 米', visible: true, covered: undefined, hidden: true })
})

it('selects the wrapped explanation across a line gap without changing its bold lead-in', async () => {
  await html(`<div class="box" style="background:white"><div style="font:20px/38px monospace;word-break:break-all"><b>Observe.</b>Look at the ear tips now</div></div>`)
  const result = await page.evaluate(() => {
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => ({}) })
    const rect = document.createRange(), bold = document.querySelector('b')!
    rect.selectNodeContents(bold.nextSibling!)
    const { x, y, width, height } = rect.getBoundingClientRect()
    const explanation = author.hit(x + width / 2, y + height / 2)?.initialValue
    const first = bold.getBoundingClientRect()
    const judgment = author.hit(first.x + first.width / 2, first.y + first.height / 2)?.initialValue
    author.dispose(); return { explanation, judgment }
  })
  expect(result).toEqual({ explanation: 'Look at the ear tips now', judgment: 'Observe.' })
})

it('moves a figure from a bar and retains independent editing of its labels', async () => {
  await html(`<div data-cw-move-anchor="heading" class="box"><h2 id="heading" style="margin:0">报名情况</h2>
    <svg width="240" height="70"><rect width="120" height="20" fill="red"/><text id="readout" x="10" y="54">甲班</text></svg>
    <button>恢复</button></div>`)
  const result = await page.evaluate(() => {
    const records: Record<string, unknown> = {}
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => records })
    const hit = (selector: string) => {
      const r = document.querySelector(selector)!.getBoundingClientRect()
      return author.hit(r.x + r.width / 2, r.y + r.height / 2)
    }
    const title = hit('rect'), label = hit('#readout'), button = hit('button')
    const geometry = author.geometry(title.node)
    const measure = () => ['h2', 'rect', '#readout', 'button'].map(selector => document.querySelector(selector)!.getBoundingClientRect().left)
    const before = measure()
    const offset = () => measure().map((x, index) => Math.round(x - before[index]!))
    records[title.authorKey] = { ...title.record, overrides: { geometry: { control: true, translateX: 13 } } }
    author.refresh()
    const moved = offset()
    records[label.authorKey] = { ...label.record, overrides: { geometry: { translateX: 17 } } }
    author.refresh()
    const individual = offset()
    author.dispose()
    return { title: title.initialValue, label: label.initialValue, button: button.initialValue,
      whole: !!geometry.control, moved, individual, reset: offset() }
  })
  expect(result).toEqual({ title: '报名情况', label: '甲班', button: '恢复', whole: true, moved: [13, 13, 13, 13],
    individual: [13, 13, 30, 13], reset: [0, 0, 0, 0] })
})

it('keeps the moved trial chart on a professional title redraw without borrowing a different trial', async () => {
  await html(`<figure data-trial-table="rates" data-id="rates"><div data-cw-move-anchor="trial-title" class="box">
    <h2 id="trial-title">报名情况</h2><svg width="240" height="40"><rect width="120" height="20"/></svg></div></figure>`)
  const result = await page.evaluate(() => {
    const records: Record<string, unknown> = {}
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => records })
    const title = document.querySelector('h2')!, rect = document.querySelector('rect')!
    const field = author.describe(title.firstChild)
    const left = rect.getBoundingClientRect().left
    records[field.authorKey] = { ...field.record, overrides: { geometry: { control: true, translateX: 15 } } }
    author.refresh()
    title.textContent = '两班报名率'
    author.refresh()
    const moved = rect.getBoundingClientRect().left - left
    const renamed = author.describe(title.firstChild)
    document.querySelector('figure')!.dataset.id = 'another'
    author.refresh()
    const other = rect.getBoundingClientRect().left - left
    author.dispose()
    return { moved, other, value: renamed.initialValue, same: renamed.authorKey === field.authorKey }
  })
  expect(result).toEqual({ moved: 15, other: 0, value: '两班报名率', same: true })
})

it('reports only visible author content and restores the same hidden leaves when they are shown', async () => {
  await html(`<style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}</style>
    <p>Visible</p><img id="photo" src="photo.png" style="opacity:0;width:240px;height:120px">
    <span id="screen-reader" class="sr-only">Hidden screen-reader label</span>
    <div id="parent" style="opacity:0"><span>Hidden parent text</span></div>
    <span id="transparent" style="color:transparent">Transparent text</span>
    <span id="inset" style="clip-path:inset(50%);display:block">Clipped inset text</span>
    <div style="width:10px;height:10px;overflow:hidden"><span style="display:block;transform:translateX(100px)">Outside clip</span></div>`)
  const result = await page.evaluate(() => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    const author = factory(document.documentElement, { records: () => ({}) })
    const hidden = author.scan().map((value: any) => value.initialValue)
    for (const id of ['photo', 'parent']) document.getElementById(id)!.style.opacity = '1'
    document.getElementById('screen-reader')!.className = ''
    document.getElementById('transparent')!.style.color = 'black'
    document.getElementById('inset')!.style.clipPath = 'none'
    const shown = author.scan().map((value: any) => value.initialValue)
    const leaf = author.scan().find((value: any) => value.initialValue === 'Hidden parent text')
    author.suppressText(leaf.authorKey)
    const editingStillRegistered = author.scan().some((value: any) => value.authorKey === leaf.authorKey)
    author.dispose(); return { hidden, shown, editingStillRegistered }
  })
  expect(result.hidden).toEqual(['Visible'])
  expect(result.shown).toEqual(['Visible', 'photo.png', 'Hidden screen-reader label', 'Hidden parent text', 'Transparent text', 'Clipped inset text'])
  expect(result.editingStillRegistered).toBe(true)
})

it('does not report content of a zero-opacity nested carrier and restores it when visible', async () => {
  await html(`<iframe id="child" style="opacity:0;width:240px;height:120px" srcdoc="<p>Nested hidden text</p>"></iframe>`)
  await page.locator('iframe').contentFrame().locator('p').waitFor()
  const result = await page.evaluate(() => {
    const lab = (window as any).HitLab, author = lab.createNestedDomAuthoring(document.documentElement, lab.createDomAuthoring, { records: () => ({}) })
    const hidden = author.scan().map((value: any) => value.initialValue)
    document.getElementById('child')!.style.opacity = '1'
    const shown = author.scan().map((value: any) => value.initialValue)
    author.dispose(); return { hidden, shown }
  })
  expect(result).toEqual({ hidden: [], shown: ['Nested hidden text'] })
})

it('keeps visible text inside a scaled clip in its viewport coordinates', async () => {
  await html(`<div style="position:absolute;left:20px;top:20px;width:120px;height:40px;clip:rect(0,120px,40px,0);transform:scale(2);transform-origin:0 0">
    <span style="position:absolute;left:80px;top:4px">Visible scaled</span></div>`)
  const shown = await page.evaluate(() => {
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => ({}) })
    const result = author.scan().map((value: any) => value.initialValue); author.dispose(); return result
  })
  expect(shown).toEqual(['Visible scaled'])
})

it('keeps opaque foreground paint blocking a lower layer and reveals it through transparency', async () => {
  await html(`<div id="under" class="box" style="background:green"></div>
    <div id="surface" class="box" style="background:white;pointer-events:none"></div>
    <div id="front" class="box" style="top:200px;background:red"><div style="width:100%;height:100%"></div></div>`)
  const result = await page.evaluate(() => {
    const at = (y: number) => (window as any).HitLab.componentPaintStack(document.documentElement, 60, y)[0]?.id
    const covered = at(50)
    document.getElementById('surface')!.style.background = 'transparent'
    return { covered, transparent: at(50), outer: at(230) }
  })
  expect(result).toEqual({ covered: 'surface', transparent: 'under', outer: 'front' })
})

it('keeps a normal or mirrored HTML image selectable across its full clickable box', async () => {
  const url = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="20" height="40" opacity=".25"/></svg>')
  const instance = (id: string, left: number, scale: number) => `
    <div data-layer="${id}" class="box" style="left:${left}px;width:80px;height:80px">
      <div data-frame="${id}" style="width:100%;height:100%">
        <div style="filter:brightness(1)"><img src="${url}" width="80" height="80" style="display:block;transform:scaleX(${scale})"></div>
      </div>
    </div>`
  await html(`<div data-layer="map" class="box" style="background:green"></div>
    ${instance('left', 20, 1)}${instance('right', 140, -1)}`)
  const hits = await page.evaluate(async () => {
    await Promise.all([...document.images].map(image => image.decode()))
    const at = (x: number) => (window as any).HitLab.componentPaintStack(document.documentElement, x, 50)[0]
      ?.closest('[data-layer]')?.dataset.layer
    const positions = [40, 80, 120, 160, 200]
    const normal = positions.map(at)
    const pointerHits = positions.map(x => document.elementFromPoint(x, 50)?.closest<HTMLElement>('[data-layer]')?.dataset.layer)
    const read = CanvasRenderingContext2D.prototype.getImageData
    try {
      CanvasRenderingContext2D.prototype.getImageData = () => { throw new DOMException('Unreadable', 'SecurityError') }
      return { normal, pointerHits, unreadable: at(80) }
    } finally { CanvasRenderingContext2D.prototype.getImageData = read }
  })
  expect(hits.pointerHits).toEqual(['left', 'left', 'map', 'right', 'right'])
  expect(hits.normal).toEqual(hits.pointerHits)
  expect(hits.unreadable).toBe('left')
})

it('selects the painted foreground even when a covered sibling is selected', async () => {
  await html(`<div class="box" id="back" style="background:white">Back</div>
    <div class="box" id="front" style="background:green">Front</div>`)
  expect(await page.evaluate(() => {
    document.getSelection()?.selectAllChildren(document.getElementById('back')!)
    const { createDomAuthoring } = (window as any).HitLab
    const adapter = createDomAuthoring(document.documentElement, { records: () => ({}) })
    const hit = adapter.hit(32, 28)?.initialValue
    adapter.dispose()
    return { selected: document.getSelection()?.toString(), hit }
  })).toEqual({ selected: 'Back', hit: 'Front' })
})

it('moves a single SVG symbol instance with its live click target after reopening', async () => {
  const source = `<svg width="400" height="180"><defs><symbol id="pin" viewBox="0 0 20 20"><circle cx="10" cy="10" r="10"/></symbol></defs>
    <g transform="translate(10 10) scale(2)"><use id="west" href="#pin" x="10" width="20" height="20"/>
      <use id="east" href="#pin" x="100" width="20" height="20"/></g></svg><output></output>
    <script>document.querySelectorAll('use').forEach(pin => pin.onclick = () => document.querySelector('output').append(pin.id))</script>`
  await html(source)
  const saved = await page.evaluate(() => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    const adapter = factory(document.documentElement, { records: () => ({}), inlineGraphics: true })
    const hit = adapter.hit(50, 30)
    return { id: hit.node.id, width: adapter.geometry(hit.node)?.frame.width,
      records: { [hit.authorKey]: { ...hit.record, overrides: { geometry: { translateY: 40 } } } } }
  })
  expect(saved).toMatchObject({ id: 'west', width: 20 })
  await html(source)
  await page.evaluate(records => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    factory(document.documentElement, { records: () => records, inlineGraphics: true }).refresh()
  }, saved.records)
  for (const [x, y, expected] of [[50, 30, ''], [50, 110, 'west'], [230, 30, 'westeast']] as const) {
    await page.mouse.click(x, y)
    expect(await page.locator('output').textContent()).toBe(expected)
  }
})

it('recolors one painted SVG shape, preserving adjacent paths, controls and the original program', async () => {
  const source = `<svg width="200" height="100" viewBox="0 0 100 50" aria-hidden="true">
    <ellipse cx="25" cy="25" rx="20" ry="15" fill="#c74124"/>
    <path d="M50 10h20v30H50Z" fill="#c74124"/><path d="M75 10h20v30H75Z" fill="#c74124"/>
  </svg><button style="position:absolute;left:225px;top:0;width:100px;height:100px">继续</button>
  <svg aria-hidden="true" style="position:absolute;left:225px;top:0;pointer-events:none" width="100" height="100">
    <circle cx="50" cy="50" r="40" fill="orange"/></svg><output></output>
  <script>document.querySelector('button').onclick = () => document.querySelector('output').append('ok')</script>`
  await html(source)
  const spot = await page.evaluate(() => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    const adapter = factory(document.documentElement, { records: () => ({}), inlineGraphics: true })
    const hit = adapter.hit(120, 50)
    const shape = adapter.scan().find((item: any) => item.authorKey === hit.authorKey)
    return { ...shape.record, ...shape, node: undefined, instanceId: 'page',
      lamp: adapter.hit(50, 50)?.node.localName, button: adapter.hit(275, 50)?.initialValue }
  })
  expect(spot).toMatchObject({ lamp: 'ellipse', button: '继续', bindingStatus: 'bound', textStyle: { fill: 'rgb(199, 65, 36)' },
    geometry: { frame: { width: 20, height: 30 } } })
  expect(authorInlineGraphic(spot)).toBe('SVG')
  const edit = { [spot.authorKey]: { ...spot.record, overrides: { style: { fill: '#f97316' } } } }
  await html(source)
  const result = await page.evaluate(records => {
    const factory = new Function(`return ${(window as any).HitLab.domAuthoringFactorySource()}`)()
    const adapter = factory(document.documentElement, { records: () => records })
    const colors = () => [...document.querySelectorAll('ellipse,path')].map(node => getComputedStyle(node).fill)
    adapter.refresh()
    const after = colors()
    records = {}
    adapter.refresh()
    return { after, undo: colors() }
  }, edit as Record<string, unknown>)
  const red = 'rgb(199, 65, 36)'
  expect(result).toEqual({ after: [red, 'rgb(249, 115, 22)', red], undo: [red, red, red] })
  await page.mouse.click(275, 50)
  expect(await page.locator('output').textContent()).toBe('ok')
})

it('offers path handles only where the path attribute controls the visible curve', async () => {
  await html(`<svg width="300" height="120" stroke="black" fill="none">
    <path id="loop" d="M0 0Q10 20 30 0"/>
    <animate href="#loop" attributeName="d" values="M0 0Q10 60 30 0;M0 0Q10 60 30 0" dur="2s" repeatCount="indefinite"/>
    <path d="M50 0Q60 20 80 0"><set attributeName="d" to="M50 0Q60 60 80 0"/></path>
    <path d="M100 0q10 20 30 0"/>
  </svg>`)
  const paths = await page.evaluate(() => {
    const author = (window as any).HitLab.createDomAuthoring(document.documentElement, { records: () => ({}), inlineGraphics: true })
    const result = [...document.querySelectorAll('path')].map(path => author.geometry(path)?.svgPath?.d ?? null)
    author.dispose()
    return result
  })
  expect(paths).toEqual([null, null, 'M100 0q10 20 30 0'])
})
