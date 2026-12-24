// @vitest-environment node
import type { Browser, Page } from '@playwright/test'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyElementDragToSource, localTranslationCss, proveHitTransformChain, visualTranslation } from '../../../src/shared/html/v2/dragHitSync'

const delta = { dx: 180, dy: 95 }
const controls = ['preset', 'mode', 'depth', 'valve']

// 《深蓝之下》压力实验的独立样例，保留深度预设、原生滑块和压力读数。
const lab = `<!doctype html><style>
  body.night { background: #123; color: white }
  button, input, svg { position: absolute; top: 40px; width: 140px; height: 40px; margin: 0 }
  #preset { left: 20px } #mode { left: 280px } #depth { left: 540px }
  svg { left: 800px; width: 360px; height: 180px }
  section { margin-top: 240px }
</style>
<button id="preset" data-depth="4000" style="translate: 7px -2px; transform: scale(.95); color: teal">4000 m</button>
<button id="mode">切换主题</button>
<input id="depth" type="range" min="0" max="4000" step="100" value="0">
<svg><g id="valve" role="button" transform="translate(10 5)" aria-pressed="false">
  <rect width="120" height="40" fill="teal"/><text x="12" y="25">阀门</text>
</g></svg>
<section><output id="pressure">0.1</output> MPa<ol id="changes"></ol></section>
<script>
  const preset = document.getElementById('preset'), depth = document.getElementById('depth')
  const valve = document.getElementById('valve')
  function redraw(event) {
    document.getElementById('pressure').textContent = ((101325 + 1025 * 9.81 * depth.value) / 1e6).toFixed(1)
    const entry = document.createElement('li')
    entry.textContent = event.isTrusted ? event.currentTarget.id : 'synthetic'
    document.getElementById('changes').append(entry)
  }
  preset.addEventListener('click', event => { depth.value = preset.dataset.depth; redraw(event) })
  depth.addEventListener('input', redraw)
  document.getElementById('mode').addEventListener('click', event => {
    document.body.classList.toggle('night')
    redraw(event)
  })
  valve.addEventListener('click', event => { valve.setAttribute('aria-pressed', 'true'); redraw(event) })
</script>`

function scene(markup: string, handler: string) {
  return `<!doctype html><style>
    #stage { position: relative; width: 480px; height: 180px }
    #target, #overlay { width: 120px; height: 40px }
  </style>
  <div id="stage">${markup}</div><button id="reset">重绘</button><output>0</output>
  <script>
    const stage = document.getElementById('stage'), target = document.getElementById('target')
    const output = document.querySelector('output')
    function hit() { output.textContent = Number(output.textContent) + 1 }
    ${handler}
  </script>`
}

const risks = [
  {
    category: 'canvas-manual-hit',
    source: scene('<canvas id="target" width="120" height="40"></canvas>', `
      const ctx = target.getContext('2d')
      ctx.fillRect(0, 0, 120, 40)
      ctx.fillStyle = 'white'
      ctx.fillText('下潜', 48, 24)
      target.addEventListener('click', event => {
        const bounds = stage.getBoundingClientRect()
        const x = event.clientX - bounds.left, y = event.clientY - bounds.top
        if (x >= 0 && x <= 120 && y >= 0 && y <= 40) hit()
      })`),
  },
  {
    category: 'detached-hitbox',
    source: scene(`<div id="target" style="pointer-events: none; background: teal">下潜</div>
      <button id="overlay" style="position: absolute; left: 0; top: 0; opacity: 0">下潜</button>`,
    "document.getElementById('overlay').addEventListener('click', hit)"),
  },
  {
    category: 'script-overwrites-transform',
    source: scene('<button id="target">下潜</button>', `
      target.addEventListener('click', hit)
      document.getElementById('reset').onclick = () => { target.style.translate = 'none' }`),
  },
  {
    category: 'delegated-coordinate-hit',
    source: scene('<button id="target">下潜</button>', `
      const regions = [{ x: 0, y: 0, width: 120, height: 40, action: hit }]
      stage.addEventListener('click', event => {
        const bounds = stage.getBoundingClientRect()
        const x = event.clientX - bounds.left, y = event.clientY - bounds.top
        const match = regions.find(r => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)
        if (match) match.action()
      })`),
  },
]

it.each(risks)('returns L3 and preserves the source for $category', ({ category, source }) => {
  const proof = proveHitTransformChain(source, '#target')
  expect(proof).toMatchObject({ provable: false, level: 'L3', category, reason: expect.stringMatching(/\S/) })
  expect(applyElementDragToSource(source, '#target', delta)).toMatchObject({
    ...proof, applied: false, source,
  })
})

it.each([
  "const alias = target; alias.style.translate = '10px'",
  "const css = target.style; css['cssText'] = 'color:red'",
  "const { style } = target; style.translate = 'none'",
  "const { style: css } = target; css.setProperty('translate', 'none')",
  "Object.assign(target.style, { translate: 'none' })",
  "document.querySelector('#target').setAttribute('style', 'margin:0')",
  "target.parentElement.innerHTML = '<button>重建</button>'",
  "const find = key => document.getElementById(key); find('stage').replaceChildren()",
  "function find(key) { return document.querySelector(key) } find('#target').outerHTML = '重建'",
  "const find = key => document.getElementById(key); find('target').style.translate = 'none'",
  "stage.outerHTML = '<section></section>'",
])('detects the writer in a redraw callback: %s', write => {
  const source = scene('<button id="target">下潜</button>', `function redraw() { ${write} }`)
  expect(applyElementDragToSource(source, 'target', delta)).toMatchObject({
    applied: false, category: 'script-overwrites-transform', source,
  })
})

it('rejects a destructured style write when adding style activates the script selector', () => {
  const source = `<button id="target">Open</button><script>
    const target = document.querySelector('button[style]')
    if (target) { const { style } = target; style.translate = 'none' }
  </script>`
  expect(proveHitTransformChain(source, 'target').provable).toBe(true)
  expect(applyElementDragToSource(source, 'target', delta)).toMatchObject({
    applied: false, category: 'script-overwrites-transform', source,
  })
})

it('external scripts alone do not imply custom hit testing or style rewrites', () => {
  const vendor = '<script src="vendor.js"></script>'
  const source = scene('<button id="target">下潜</button>', 'target.onclick = hit') + vendor
  expect(applyElementDragToSource(source, 'target', delta).applied).toBe(true)
  const unsafe = source + '<script>reset.onclick = () => target.style.translate = "none"</script>'
  expect(applyElementDragToSource(unsafe, 'target', delta)).toMatchObject({
    applied: false, category: 'script-overwrites-transform', source: unsafe,
  })
  for (const tag of ['canvas', 'div', 'p', 'button']) {
    expect(applyElementDragToSource(`<${tag} id="target">标题</${tag}>` + vendor, 'target', delta).applied).toBe(true)
  }
  const embedded = `<script>const vendor = '${'x'.repeat(300_000)}'</script>`
  const withHandler = embedded + '<button id="target" onclick="this.style.translate=\'none\'">Go</button>'
  expect(applyElementDragToSource(withHandler, 'target', delta)).toMatchObject({
    applied: false, category: 'script-overwrites-transform', source: withHandler,
  })
})

it('does not tie an unaligned sibling, decoration or clipped announcement to this control', () => {
  const source = scene(`<button id="target">Read</button>
    <p aria-live="polite" style="position:absolute;clip:rect(0, 0, 0, 0)"></p>
    <div id="overlay" style="position:absolute"></div>`, 'target.onclick = hit')
  expect(applyElementDragToSource(source, 'target', delta).applied).toBe(true)
  const active = source + '<script>overlay.addEventListener("click", hit)</script>'
  expect(applyElementDragToSource(active, 'target', delta).applied).toBe(true)
  const elsewhere = active.replace('id="overlay" style="position:absolute"', 'id="overlay" style="position:absolute;left:320px;top:0"')
  expect(applyElementDragToSource(elsewhere, 'target', delta).applied).toBe(true)
})

it('distinguishes a linked overlay from an independent labelled button', () => {
  const source = `<style>.control { position: absolute; background: transparent }</style>
    <button id="preset">深潜</button>
    <button class="control">上浮</button>`
  expect(proveHitTransformChain(source, 'preset').provable).toBe(true)
  const navigation = source.replace('class="control"', 'class="control" data-target="#preset"')
  expect(proveHitTransformChain(navigation, 'preset').provable).toBe(true)
  const linked = source.replace('class="control"', 'class="control" data-hit-for="#preset"')
  expect(proveHitTransformChain(linked, 'preset')).toMatchObject({ provable: false, category: 'detached-hitbox' })
})

it.each(['absolute', 'fixed'])('detects an empty %s hitbox with no declared background', position => {
  const source = scene(`<button id="target">下潜</button>
    <div id="overlay" style="position: ${position}; inset: 0"></div>`,
  "document.getElementById('overlay').onclick = hit")
  expect(applyElementDragToSource(source, 'target', delta)).toMatchObject({
    applied: false, level: 'L3', category: 'detached-hitbox', source,
  })
  expect(proveHitTransformChain(source.replace('inset: 0', 'inset: 0; pointer-events: none'), 'target').provable).toBe(true)
})

it('detects an empty absolute hitbox beside the target wrapper', () => {
  const source = scene('<div><button id="target">Open</button></div><div id="overlay" style="position:absolute;inset:0"></div>',
    'overlay.onclick = hit')
  expect(applyElementDragToSource(source, 'target', delta)).toMatchObject({
    applied: false, category: 'detached-hitbox', source,
  })
})

it.each([
  ['canvas', 'target', 'x', 'canvas-manual-hit'],
  ['canvas', 'target', 'y', 'canvas-manual-hit'],
  ['button', 'stage', 'layerX', 'delegated-coordinate-hit'],
  ['button', 'stage', 'layerY', 'delegated-coordinate-hit'],
])('detects %s hits via %s and event.%s', (tag, listener, key, category) => {
  const source = scene(`<${tag} id="target"></${tag}>`, `${listener}.onclick = event => { if (event.${key} < 40) hit() }`)
  expect(applyElementDragToSource(source, 'target', delta)).toMatchObject({ applied: false, level: 'L3', category, source })
})

it('detects delegated hits using loose equality on a coordinate bucket', () => {
  const source = scene('<button id="target">Open</button>',
    'stage.onclick = event => { if (Math.floor(event.x / 140) == 0) hit() }')
  expect(applyElementDragToSource(source, 'target', delta)).toMatchObject({
    applied: false, category: 'delegated-coordinate-hit', source,
  })
})

it('follows a named coordinate handler through a local helper', () => {
  const source = scene('<button id="target">下潜</button>', `
    function inside({ clientX, clientY }) { return clientX < 120 && clientY < 40 }
    function delegate(e) { if (inside(e)) hit() }
    stage.onclick = delegate`)
  expect(proveHitTransformChain(source, '#target')).toMatchObject({ provable: false, category: 'delegated-coordinate-hit' })
  expect(visualTranslation(source, source.indexOf('<button id="target"'), { computedTranslate: 'none' }))
    .toMatchObject({ provable: false, category: 'delegated-coordinate-hit' })
  const relative = source.replaceAll('clientX', 'offsetX').replaceAll('clientY', 'offsetY')
  expect(applyElementDragToSource(relative, '#target', delta).applied).toBe(true)
})

it('unresolved redraw helpers and unrelated pointer reads do not veto ordinary DOM or delegated events', () => {
  const source = scene('<div id="target">Open</div>', `
    function render(panel) { panel.innerHTML = ''; panel.style.translate = 'none' }
    stage.addEventListener('click', event => {
      const click = event.clientX
      if (event.target.closest('#target') && output.value !== 'closed') hit()
    })
    document.addEventListener('pointermove', e => { if (e.clientY < 20) output.value = 'hint' })
  `)
  expect(applyElementDragToSource(source, '#target', delta).applied).toBe(true)
})

it('composes runtime CSS and previous drags without converting relative units or losing depth', () => {
  expect(localTranslationCss('none', 13, -2)).toBe('13px -2px')
  const first = localTranslationCss('-50% calc(1em + 2px) 5px', 13, -7)
  expect(localTranslationCss(first, 3, -4)).toBe('calc(-50% + 16px) calc(1em - 9px) 5px')
})

it('checks independent rotate and translate writers separately on a currently visible slide', () => {
  const source = '<div id="target" hidden>Next</div><script>target.onclick=()=>{ target.style.translate="none" }</script>'
  expect(proveHitTransformChain(source, 'target', { computedDisplay: 'block', resize: 'rotate' }).provable).toBe(true)
  expect(proveHitTransformChain(source, 'target', { computedDisplay: 'block' })).toMatchObject({
    provable: false, category: 'script-overwrites-transform',
  })
  const panel = '<p id="target" hidden>Visible after navigating</p>'
  expect(visualTranslation(panel, 0, { computedTranslate: 'none' })?.provable).toBe(true)
})

it('limits the proof to the selected element and its hit chain', () => {
  const source = scene(`<button data-depth="4000" id="target"
    style='color: teal; translate: 10% calc(1em + 2px) 4px !important; transform: rotate(2deg)'>下潜</button>`,
  `function redraw() {
     const target = document.querySelector('output')
     target.innerHTML = '<b>0</b>'
     target.style.transform = 'scale(2)'
     const { style } = target
     style.translate = 'none'
     target.onclick = e => { if (e.clientX < 120) hit() }
   }
   stage.onclick = e => { if (e.target.closest('button')) hit() }`)
  const result = applyElementDragToSource(source, '#stage > button[data-depth="4000"]', { dx: -8, dy: 4 })
  expect(result.applied).toBe(true)
  expect(result.source).toContain('translate: calc(10% - 8px) calc(1em + 6px) 4px !important;')
  expect(result.source).toContain('color: teal; transform: rotate(2deg)')
  expect(result.source.slice(result.source.indexOf('<script>'))).toBe(source.slice(source.indexOf('<script>')))
  expect(applyElementDragToSource(source, 'button', delta)).toMatchObject({ applied: false, source })
})

const cascade = `<style>
#preset { translate: 100px 0 }
button { translate: 0 0 }
</style>
<button id="preset">Open</button>`
const nudge = { dx: 10, dy: 0 }

it('composes measured nested translate and preserves its winning priority', () => {
  const source = '<style>#preset { @media screen { & { translate: 100px 0 } } }</style><button id="preset">Open</button>'
  const probe = { computedTranslate: '100px' }
  const refusal = { applied: false, level: 'L3', category: 'unproven' }
  expect(applyElementDragToSource(source, 'preset', nudge)).toMatchObject({ ...refusal, source })
  expect(applyElementDragToSource(source, 'preset', nudge, probe).source).toContain('translate: 110px 0px;')
  const important = source.replace('100px 0', '100px 0 !important')
  expect(applyElementDragToSource(important, 'preset', nudge, probe).source).toContain('translate: 110px 0px !important;')
})

it('checks stylesheet priority on the same element after adding style', () => {
  const source = '<style>button[style] { translate: 0px !important }</style><button id="preset">Open</button>'
  const selector = 'button:not([style])'
  expect(proveHitTransformChain(source, selector).provable).toBe(true)
  expect(applyElementDragToSource(source, selector, nudge, { computedTranslate: 'none' })).toMatchObject({
    applied: false, level: 'L3', category: 'unproven', reason: expect.stringContaining('!important'), source,
  })
  expect(applyElementDragToSource(source.replace('button[style]', 'a[style]'), selector, nudge).applied).toBe(true)
})

it.each([
  cascade,
  '<style>#preset { & { translate: 4em } }</style><button id="preset">Open</button>',
  '<style>@supports (display: grid) { #preset { & { translate: 4em } } }</style><button id="preset">Open</button>',
  '<style>@container (width > 10px) { #preset { & { translate: 4em } } }</style><button id="preset">Open</button>',
  '<style>@media print { button { translate: 4em } }</style><button id="preset">Open</button>',
  '<style>button { @media screen { translate: 4em } }</style><button id="preset">Open</button>',
  '<style>@layer base { button { translate: 20% } }</style><button id="preset">Open</button>',
  '<link rel="stylesheet" href="controls.css"><button id="preset">Open</button>',
])('preserves the exact source when static CSS cannot establish the translation: %s', source => {
  expect(applyElementDragToSource(source, '#preset', nudge)).toMatchObject({
    applied: false, provable: false, level: 'L3', category: 'unproven', reason: expect.stringMatching(/translate/), source,
  })
})

it('keeps winning inline units and composes measured stylesheet !important overrides', () => {
  const source = cascade.replace('<button ', '<button style="translate: 2em" ')
  const probe = { computedTranslate: '32px' }
  for (const options of [undefined, probe]) {
    expect(applyElementDragToSource(source, '#preset', nudge, options).source).toContain('translate: calc(2em + 10px) 0px;')
  }
  const overridden = source.replace('100px 0', '100px 0 !important')
  expect(applyElementDragToSource(overridden, '#preset', nudge, { computedTranslate: '100px' }).source)
    .toContain('translate: 110px 0px !important;')
})

function moveControls(probes?: Awaited<ReturnType<typeof measure>>[]) {
  let source = lab
  for (const [index, id] of controls.entries()) {
    expect(proveHitTransformChain(source, id, probes?.[index]).provable).toBe(true)
    const result = applyElementDragToSource(source, '#' + id, delta, probes?.[index])
    expect(result.applied).toBe(true)
    source = result.source
  }
  return source
}

it('persists CSS in the selected start tags without playback code', () => {
  const source = moveControls()
  expect(source).not.toMatch(/domTextOverrides|data-cw-author-key|cw-html-authoring-records|data-gl-/i)
  expect(source.match(/<script\b/gi)).toHaveLength(1)
  expect(source).toContain('transform: scale(.95); color: teal')
  expect(source).toContain('transform="translate(10 5)"')
  expect(source).toContain('translate: 187px 93px')
  expect(source.match(/translate: 180px 95px/g)).toHaveLength(3)
})

function measure(page: Page, id: string) {
  return page.locator('#' + id).evaluate(element => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return {
      x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, left: rect.left, right: rect.right,
      computedTranslate: style.translate, computedDisplay: style.display,
    }
  })
}

function expectMoved(before: { x: number; y: number }, after: { x: number; y: number }) {
  expect(Math.abs(after.x - before.x - delta.dx)).toBeLessThan(1)
  expect(Math.abs(after.y - before.y - delta.dy)).toBeLessThan(1)
}

describe('headless Chromium mouse hit testing', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await launchTestChromium()
  }, 30_000)
  afterAll(async () => { await browser?.close() })

  it('uses the measured axes for a multi-value variable while keeping all original layout pins', async () => {
    const source = `<style>body{--offset:20px -4px;--pin:15%}</style>
      <button id="preset" style="position:absolute;left:var(--pin);top:10%;translate:var(--offset)">Open</button>`
    const page = await browser.newPage({ offline: true })
    try {
      await page.setContent(source)
      const before = await measure(page, 'preset')
      const result = applyElementDragToSource(source, 'preset', delta, before)
      expect(result.source).toContain('left:var(--pin)')
      await page.setContent(result.source)
      expectMoved(before, await measure(page, 'preset'))
    } finally { await page.close() }
  })

  it.each(['div', 'canvas'])('keeps %s hit tests using the live target rect at the moved location', async tag => {
    const source = scene(`<${tag} id="target">Open</${tag}>`, `
      stage.addEventListener('click', event => {
        if (event.target !== target) return
        const bounds = target.getBoundingClientRect()
        const x = event.clientX - bounds.left
        if (x > 0 && x < bounds.width) hit()
      })`)
    const result = applyElementDragToSource(source, 'target', delta)
    expect(result.applied).toBe(true)
    const page = await browser.newPage({ offline: true })
    try {
      await page.setContent(result.source)
      const point = await measure(page, 'target')
      await page.mouse.click(point.x - delta.dx, point.y - delta.dy)
      expect(await page.locator('output').textContent()).toBe('0')
      await page.mouse.click(point.x, point.y)
      expect(await page.locator('output').textContent()).toBe('1')
    } finally { await page.close() }
  })

  it.each(['', 'position:absolute;left:11%!important'])('moves a linked-stylesheet button and keeps its hit position (%s)', async inset => {
    const css = encodeURIComponent('button{translate:16px 7px !important;width:90px;height:32px;transform:rotate(2deg);' + inset + '}')
    const source = '<link rel="stylesheet" href="data:text/css,' + css + '">' +
      '<button id="preset" onclick="this.dataset.hit=1">Open</button>'
    const page = await browser.newPage({ offline: true })
    try {
      await page.setContent(source)
      const before = await measure(page, 'preset')
      expect(before.computedTranslate).toBe('16px 7px')
      const basis = inset ? await page.locator('#preset').evaluate(el => ({ width: document.documentElement.clientWidth,
        insets: { left: String(el.computedStyleMap().get('left')) } })) : undefined
      const result = applyElementDragToSource(source, '#preset', delta, { ...before, basis })
      expect(result.applied).toBe(true)
      await page.setContent(result.source)
      const after = await measure(page, 'preset')
      expectMoved(before, after)
      await page.mouse.click(after.x, after.y)
      expect(await page.locator('#preset').getAttribute('data-hit')).toBe('1')
    } finally { await page.close() }
  })

  it('keeps the moved hit after a sibling redraw and the control’s own transform animation', async () => {
    const source = scene('<button id="target">Read</button><aside id="story"></aside>', `
      const find = key => document.getElementById(key), panel = find('story')
      const alias = find('target')
      alias.onclick = () => {
        panel.innerHTML = '<p>Next</p>'
        alias.innerHTML = 'Read again'
        alias.style.transform = 'rotate(3deg)'
        hit()
      }
      reset.onclick = () => { const { style: css } = alias; css.setProperty('transform', 'none') }
    `)
    const result = applyElementDragToSource(source, 'target', delta)
    expect(result.applied).toBe(true)
    const page = await browser.newPage()
    try {
      await page.setContent(source)
      const old = await measure(page, 'target')
      // The two documents declare the same global const bindings.
      await page.goto('about:blank')
      await page.setContent(result.source)
      const moved = await measure(page, 'target')
      expectMoved(old, moved)
      await page.mouse.click(old.x, old.y)
      expect(await page.locator('output').textContent()).toBe('0')
      await page.mouse.click(moved.x, moved.y)
      expect(await page.locator('#story').textContent()).toBe('Next')
      expect(await page.locator('#target').evaluate(el => el.style.transform)).toBe('rotate(3deg)')
      expectMoved(old, await measure(page, 'target'))
      await page.locator('#reset').click()
      expectMoved(old, await measure(page, 'target'))
      await page.mouse.click(moved.x, moved.y)
      expect(await page.locator('output').textContent()).toBe('2')
    } finally { await page.close() }
  })

  it('moves from the measured CSS winner and transfers the clickable edge by 10px', async () => {
    const page = await browser.newPage()
    await page.setContent(cascade)
    const oldRect = await measure(page, 'preset')
    expect(oldRect.computedTranslate).toBe('100px')
    const result = applyElementDragToSource(cascade, '#preset', nudge, oldRect)
    expect(result.applied).toBe(true)
    expect(result.source).toContain('translate: 110px 0px;')

    await page.setContent(result.source)
    const newRect = await measure(page, 'preset')
    expect(Math.abs(newRect.left - oldRect.left - nudge.dx)).toBeLessThan(1)
    const button = page.locator('#preset')
    await button.evaluate(el => {
      el.addEventListener('click', event => { if (event.isTrusted) el.setAttribute('data-hit', 'yes') })
    })
    // The centers overlap. Click the strips vacated on the left and gained on the right.
    await page.mouse.click(oldRect.left + nudge.dx / 2, oldRect.y)
    expect(await button.getAttribute('data-hit')).toBeNull()
    await page.mouse.click(newRect.right - nudge.dx / 2, newRect.y)
    expect(await button.getAttribute('data-hit')).toBe('yes')
    await page.close()
  }, 15_000)

  it('moves native controls and SVG hits across redraws with source CSS alone', async () => {
    const original = await browser.newPage()
    await original.setContent(lab)
    const origins = await Promise.all(controls.map(id => measure(original, id)))
    await original.close()

    const source = moveControls(origins)
    const page = await browser.newPage()
    await page.setContent(source)
    const events = page.locator('#changes li')
    async function checkPositions() {
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const positions = await Promise.all(controls.map(id => measure(page, id)))
      positions.forEach((pos, index) => expectMoved(origins[index], pos))
      return positions
    }

    await page.locator('#mode').click()
    expect(await events.allTextContents()).toEqual(['mode'])
    expect(await page.locator('body').getAttribute('class')).toBe('night')
    const positions = await checkPositions()
    for (const [index, id] of controls.entries()) {
      const before = await events.allTextContents()
      const { x: oldX, y: oldY } = origins[index]
      await page.mouse.click(oldX, oldY)
      expect(await events.allTextContents()).toEqual(before)
      const { x: newX, y: newY } = positions[index]
      await page.mouse.click(newX, newY)
      expect(await events.allTextContents()).toEqual([...before, id])
      if (id === 'preset') expect(await page.locator('#pressure').textContent()).toBe('40.3')
      if (id === 'mode') expect(await page.locator('body').getAttribute('class')).toBe('')
      if (id === 'depth') expect(await page.locator('#pressure').textContent()).toBe('20.2')
      if (id === 'valve') expect(await page.locator('#valve').getAttribute('aria-pressed')).toBe('true')
    }
    await page.locator('#mode').click()
    expect(await page.locator('body').getAttribute('class')).toBe('night')
    await checkPositions()
    await page.close()
  }, 30_000)

  it.each(risks)('demonstrates why moving only the visual fails for $category', async ({ category, source }) => {
    const page = await browser.newPage()
    await page.setContent(source)
    const output = page.locator('output')
    const old = await measure(page, 'target')
    await page.mouse.click(old.x, old.y)
    expect(await output.textContent()).toBe('1')

    // 反事实对照只改浏览器内的视觉层，绕过拒写以实测热区脱节或重绘回跳。
    await page.locator('#target').evaluate((element, { dx, dy }) => {
      element.style.translate = dx + 'px ' + dy + 'px'
    }, delta)
    const moved = await measure(page, 'target')
    expectMoved(old, moved)
    if (category === 'script-overwrites-transform') {
      await page.locator('#reset').click()
      expect(await measure(page, 'target')).toEqual(old)
    }
    await page.mouse.click(moved.x, moved.y)
    expect(await output.textContent()).toBe('1')
    if (category !== 'canvas-manual-hit') {
      await page.mouse.click(old.x, old.y)
      expect(await output.textContent()).toBe('2')
    }
    await page.close()
  }, 15_000)
})
