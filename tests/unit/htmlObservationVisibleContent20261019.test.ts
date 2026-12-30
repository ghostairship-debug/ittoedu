// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { htmlActionScript, type HtmlPageActionResult, type HtmlPageOperation, type HtmlPageState,
  type HtmlScrollCandidate } from '../../src/main/workbench/observation/HtmlActionPageScript'
import { HtmlActionService } from '../../src/main/workbench/observation/HtmlActionService'
import type { HtmlActionFramePort } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import type { HtmlPreviewAutomationContext } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { htmlActionToolSchemas } from '../../src/core/tools/HtmlActionTools'

const opened: JSDOM[] = []
afterEach(() => { for (const dom of opened.splice(0)) dom.window.close() })

function fixture(markup: string, width = 600, height = 400) {
  const dom = new JSDOM(`<!doctype html><html><body>${markup}</body></html>`, { url: 'https://local.test/', runScripts: 'outside-only' })
  opened.push(dom)
  const { window } = dom
  Object.defineProperties(window, { innerWidth: { value: width }, innerHeight: { value: height } })
  // Chromium inherits contenteditable through nested markup; jsdom omits it.
  Object.defineProperty(window.HTMLElement.prototype, 'isContentEditable', { configurable: true, get(this: HTMLElement): boolean {
    const setting = this.getAttribute('contenteditable')
    if (setting === 'false') return false
    if (setting === '' || setting === 'true' || setting === 'plaintext-only') return true
    return this.parentElement?.isContentEditable ?? false
  } })
  const rect = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h, left: x, top: y, right: x + w, bottom: y + h })
  for (const element of window.document.querySelectorAll('*')) {
    Object.defineProperty(element, 'getBoundingClientRect', { configurable: true, value: () => {
      const geometry = element.closest('[data-rect]')?.getAttribute('data-rect')?.split(',').map(Number)
      return geometry ? rect(geometry[0]!, geometry[1]!, geometry[2]!, geometry[3]!) : rect(0, 0, width, height)
    } })
    Object.defineProperty(element, 'getClientRects', { configurable: true, value: () => {
      for (let parent: Element | null = element; parent; parent = parent.parentElement) if (window.getComputedStyle(parent).display === 'none') return []
      return [element.getBoundingClientRect()]
    } })
  }
  // jsdom has no layout. Supply range geometry, including a wrapping node whose
  // individual glyphs cross the viewport/ancestor/host clipping boundaries.
  Object.defineProperty(window.Range.prototype, 'getClientRects', { value: function (this: Range) {
    const node = this.startContainer as Text, parent = node.parentElement!
    const bounds = parent.getBoundingClientRect()
    const layout = parent.getAttribute('data-text-layout')?.split(',').map(Number)
    if (!layout) return [bounds]
    const [columns = 5, glyphWidth = 20, lineHeight = 20] = layout
    const result = []
    for (let offset = this.startOffset; offset < this.endOffset; offset += 1) {
      result.push(rect(bounds.x + offset % columns * glyphWidth, bounds.y + Math.floor(offset / columns) * lineHeight, glyphWidth, lineHeight))
    }
    return result
  } })
  return { window, evaluate: <T = HtmlPageState>(operation: HtmlPageOperation = { type: 'observe' }) => window.eval(htmlActionScript(operation)) as T }
}

it('keeps block readings distinct inside a focus target and preserves inline negation', () => {
  const f = fixture('<main tabindex="-1"><h2>两组比较</h2><p>75 / 100 · 75%</p>'
    + '<p>未<strong>通过</strong></p><div role="button" tabindex="0"><span>再</span>算一次</div></main>')
  const state = f.evaluate()
  const readings = state.elements.flatMap(element => element.textRuns ?? [element.text])
  expect(readings).toEqual(expect.arrayContaining(['两组比较', '75 / 100 · 75%', '未通过', '再算一次']))
  expect(readings).not.toContain('通过')
  expect(state.elements.find(e => e.role === 'button')?.interactive).toBe(true)
})

function visibleReport(state: HtmlPageState) {
  // Fingerprints are private action preparation data, stripped by HtmlActionService.
  return { structure: state.structure, elements: state.elements.map(({ label, text, value }) => ({ label, text, value })) }
}

it('reports only live visible toggle states without treating existing button captions as changes', () => {
  const { window, evaluate } = fixture(`<button aria-pressed="false">40 mm</button>
    <button aria-pressed="mixed">全部</button><button aria-pressed="undefined">普通</button>
    <div role="checkbox" aria-label="部分" aria-checked="mixed"></div>
    <input type="checkbox" aria-label="复选" aria-checked="true" checked>
    <input type="radio" aria-label="单选" aria-checked="false">
    <button aria-pressed="true" data-rect="0,700,80,30">屏外</button>`)
  const states = () => Object.fromEntries(evaluate().elements.map(e => [e.label, e.controlState]))
  const checkbox = window.document.querySelector<HTMLInputElement>('input[type=checkbox]')!
  const radio = window.document.querySelector<HTMLInputElement>('input[type=radio]')!
  checkbox.checked = false
  radio.checked = true
  expect(states()).toEqual({ '40 mm': { pressed: false }, '全部': { pressed: 'mixed' }, '普通': undefined,
    '部分': { checked: 'mixed' }, '复选': { checked: false }, '单选': { checked: true } })
  window.document.querySelector('button')!.setAttribute('aria-pressed', 'true')
  checkbox.indeterminate = true
  radio.checked = false
  expect(states()).toMatchObject({ '40 mm': { pressed: true }, '复选': { checked: 'mixed' }, '单选': { checked: false } })
  const report = evaluate().elements
  expect(report.find(e => e.label === '普通')).not.toHaveProperty('controlState')
  expect(report.some(e => e.label === '屏外')).toBe(false)
})

it('separates an offscreen named input from visible evidence and still rejects a covered hit after scrolling', () => {
  const { window, evaluate } = fixture(`<label for="quantity">数量</label>
    <input id="quantity" type="number" data-rect="10,720,90,40">
    <label><input type="radio" name="choice"><span>改变数量</span></label><div id="cover"></div>`)
  const { document } = window, field = document.getElementById('quantity')!
  let scrolls = 0
  field.scrollIntoView = () => { scrolls++; field.setAttribute('data-rect', '10,90,90,40') }
  document.elementFromPoint = () => document.getElementById('cover')
  const frame = evaluate({ type: 'observe', scrollTargets: true })
  expect(frame.elements.some(e => e.role === 'spinbutton')).toBe(false)
  expect(frame.scrollTargets).toEqual([{ label: '数量', role: 'spinbutton' }])
  const targets = evaluate<HtmlScrollCandidate[]>({ type: 'locate', label: '数量', action: 'input' })
  expect(targets).toMatchObject([{ tag: 'input', role: 'spinbutton', label: '数量', editable: true }])
  expect(scrolls).toBe(0)
  const { path, fingerprint } = targets[0]!
  expect(evaluate({ type: 'reveal', path, fingerprint })).toEqual({ applied: true })
  expect(scrolls).toBe(1)
  const visible = evaluate().elements
  expect(visible.find(e => e.role === 'radio')?.label).toBe('改变数量')
  expect(visible.find(e => e.role === 'spinbutton')?.nodeId).toBe(targets[0]!.nodeId)
  expect(evaluate({ type: 'input', path, fingerprint, value: '10' })).toMatchObject({ applied: false, reason: 'covered-element' })
  field.setAttribute('aria-label', '另一个字段')
  expect(evaluate({ type: 'reveal', path, fingerprint })).toMatchObject({ applied: false, reason: 'stale-element' })
  expect(scrolls).toBe(1)
})

it('reveals a control inside a scrollable dialog without scrolling its clipped ancestors', () => {
  const { window, evaluate } = fixture(`<section style="overflow-y:hidden" data-rect="0,70,280,150">
    <div role="dialog" style="overflow-y:auto" data-rect="0,80,280,130">
      <button data-rect="20,340,100,40">继续</button>
    </div></section>`)
  const { document } = window
  const mask = document.querySelector('section')!, dialog = document.querySelector('div')!, button = document.querySelector('button')!
  Object.defineProperties(dialog, { scrollHeight: { value: 400 }, clientHeight: { value: 130 } })
  Object.defineProperties(mask, { scrollHeight: { value: 480 }, clientHeight: { value: 150 } })
  let scrolls = 0
  dialog.scrollBy = ((options: ScrollToOptions) => {
    scrolls++
    button.setAttribute('data-rect', `20,${340 - options.top!},100,40`)
  }) as typeof dialog.scrollBy
  mask.scrollBy = button.scrollIntoView = () => { throw Error('must not scroll the mask') }
  document.elementFromPoint = () => button
  const locate = () => evaluate<HtmlScrollCandidate[]>({ type: 'locate', label: '继续', action: 'click' })
  expect(evaluate().elements.some(e => e.label === '继续')).toBe(false)
  const { path, fingerprint } = locate()[0]!
  expect(scrolls).toBe(0)
  expect(evaluate({ type: 'reveal', path, fingerprint })).toEqual({ applied: true })
  expect(scrolls).toBe(1)
  expect(evaluate().elements.find(e => e.label === '继续')?.interactive).toBe(true)
  expect(evaluate({ type: 'click', path, fingerprint })).toMatchObject({ applied: true })
  dialog.setAttribute('data-rect', '0,300,280,130')
  expect(locate()).toEqual([])
})

it('does not reveal collapsed, hidden, restricted or clipped fields', () => {
  const { evaluate } = fixture(`<section hidden><input aria-label="数据"></section>
    <div style="opacity:0"><input aria-label="数据"></div><input disabled aria-label="数据">
    <div inert><input aria-label="数据"></div><input type="password" aria-label="数据">
    <input readonly aria-label="数据">
    <div style="overflow-y:hidden" data-rect="0,0,100,30"><input data-rect="10,500,80,20" aria-label="数据"></div>`)
  expect(evaluate({ type: 'locate', label: '数据', action: 'input' })).toEqual([])
})

it('omits zero-area CSS clips until revealed and still reports covered controls', () => {
  const { window, evaluate } = fixture(`<a href="#main" style="position:absolute;clip:rect(0px,0px,0px,0px)">跳到正文</a>
    <div style="position:fixed;clip:rect(2px,30px,2px,0px)"><button aria-label="返回">返回</button></div>
    <button style="position:absolute;clip:rect(0px,80px,20px,0px)" data-rect="10,10,80,20">下一步</button>
    <div id="cover"></div>`)
  const { document } = window
  document.elementFromPoint = () => document.getElementById('cover')
  const state = evaluate({ type: 'observe', scrollTargets: true })
  expect(state.elements.map(e => e.label)).toEqual(['下一步'])
  expect(state.observationIssues).toMatchObject([{ kind: 'control-center-covered', target: '下一步' }])
  expect(state.scrollTargets).toBeUndefined()
  expect(evaluate({ type: 'locate', label: '返回', action: 'click' })).toEqual([])
  const link = document.querySelector('a')!
  link.style.clip = 'auto'
  document.elementFromPoint = () => link
  expect(evaluate().elements.find(e => e.tag === 'a')).toMatchObject({ label: '跳到正文', interactive: true })
})

it('locates a clipped native choice through its visible label and reads the live checked state', () => {
  const clip = 'position:absolute;clip:rect(0px,0px,0px,0px)'
  const { window, evaluate } = fixture(`<label><input type="radio" style="${clip}" checked>甲组</label>
    <div style="${clip}"><input type="checkbox" id="detail"></div><label for="detail">显示详情</label>`)
  const choices = () => evaluate().elements.filter(e => e.interactive)
  expect(choices()).toMatchObject([
    { tag: 'label', label: '甲组', controlState: { checked: true } },
    { tag: 'label', label: '显示详情', controlState: { checked: false } },
  ])
  for (const { label, path } of choices())
    expect(evaluate({ type: 'locate', label, action: 'click' })).toMatchObject([{ tag: 'label', path }])
  window.document.querySelector<HTMLLabelElement>('label[for]')!.click()
  expect(choices()[1]?.controlState?.checked).toBe(true)
})

it('reports unique visible text owners and controls without ancestor, hidden or source text duplication', () => {
  const f = fixture(`<main><section><article>
    <h1>Visible <span style="display:none">HIDDEN_DISPLAY</span>heading</h1>
    <div><p id="result">Actual answer: <strong>42</strong><span style="visibility:hidden">HIDDEN_VISIBILITY</span></p></div>
    <button id="go"><span>Continue</span><span style="display:none">HIDDEN_BUTTON</span></button>
    <input aria-label="Answer" value="42">
    <div style="opacity:0">HIDDEN_OPACITY</div><div style="content-visibility:hidden">HIDDEN_CONTENT</div>
    <script>const HIDDEN_SCRIPT = 'source';</script><style>.HIDDEN_STYLE { color: red }</style>
    <template>HIDDEN_TEMPLATE</template><noscript>HIDDEN_NOSCRIPT</noscript>
  </article></section></main>`)
  const state = f.evaluate()
  expect(state.structure).toEqual(['Visible heading', 'Actual answer:', '42', 'Continue'])
  expect(state.elements.map(element => element.tag)).toEqual(['button', 'input', 'h1', 'p', 'strong'])
  expect(state.elements.find(element => element.tag === 'button')).toMatchObject({ label: 'Continue', text: 'Continue' })
  expect(state.elements.find(element => element.tag === 'input')).toMatchObject({ label: 'Answer', value: '42', editable: true })
  expect(JSON.stringify(visibleReport(state))).not.toContain('HIDDEN_')
  f.window.document.querySelector('#result')!.textContent = 'Actual answer: 84'
  const updated = f.evaluate()
  expect(updated.structure).toContain('Actual answer: 84')
  expect(updated.structure).not.toContain('Actual answer:')
})

it('retains every visible candidate and feedback beyond 4000 characters for service pagination', () => {
  const paragraphs = Array.from({ length: 135 }, (_, index) => `<p>Visible item ${index}: ${'readable '.repeat(10)}</p>`).join('')
  const f = fixture(`<main><section>${paragraphs}<output>FINAL_RESULT_135</output></section></main>`)
  const state = f.evaluate()
  expect(state.elements).toHaveLength(136)
  expect(state.matchedElements).toBe(136)
  expect(state.structure).toHaveLength(136)
  expect(state.structure.join('\n').length).toBeGreaterThan(4000)
  expect(state.structure.at(-1)).toBe('FINAL_RESULT_135')
  expect(state.elements.at(-1)).toMatchObject({ tag: 'output', text: 'FINAL_RESULT_135' })
  expect(state.elements.some(element => element.tag === 'main' || element.tag === 'section')).toBe(false)
})

it('keeps a long visible element label and text complete for full detail and tail filtering', () => {
  const text = `${'Readable text '.repeat(60)}ACTUAL_RESULT_AT_TAIL`
  const f = fixture(`<p>${text}</p>`)
  const state = f.evaluate()
  expect(state.elements[0]).toMatchObject({ label: text, text })
  expect(state.structure).toEqual([text])
})

it('clips a wrapping text node and its reported element to the actual visible viewport and host rectangle', () => {
  const f = fixture(`<div style="overflow-y:hidden" data-rect="0,0,200,60">
    <p data-rect="-20,20,100,60" data-text-layout="5,20,20">ABCDEFGHIJKLMNO</p>
    <p data-rect="0,110,100,20">OFFSCREEN_RESULT</p>
  </div>`, 300, 100)
  const state = f.evaluate({ type: 'observe', clip: { x: 0, y: 20, width: 60, height: 40 } })
  expect(state.structure).toEqual(['BCD GHI'])
  expect(state.elements).toHaveLength(1)
  expect(state.elements[0]).toMatchObject({ tag: 'p', label: 'BCD GHI', text: 'BCD GHI', rect: { x: 0, y: 20, width: 60, height: 40 } })
  expect(state.observationIssues).toEqual([{ kind: 'clipped-text', target: 'BCD GHI' }])
  expect(JSON.stringify(visibleReport(state))).not.toContain('OFFSCREEN_RESULT')
})

it('keeps observed control fingerprints usable without changing trusted input preparation or dispatching events', () => {
  const f = fixture('<button><span>Go</span><span style="display:none">Private label</span></button><input aria-label="Answer" value="initial">')
  let hit: Element = f.window.document.querySelector('button')!
  Object.defineProperty(f.window.document, 'elementFromPoint', { value: () => hit })
  let clicks = 0, inputs = 0
  hit.addEventListener('click', () => { clicks += 1 })
  f.window.document.querySelector('input')!.addEventListener('input', () => { inputs += 1 })
  const state = f.evaluate({ type: 'observe', clip: { x: 10, y: 10, width: 100, height: 50 } })
  const button = state.elements.find(element => element.tag === 'button')!
  expect(button.label).toBe('Go')
  expect(f.evaluate({ type: 'click', path: button.path, fingerprint: button.fingerprint })).toMatchObject({ applied: true })
  const input = state.elements.find(element => element.tag === 'input')!
  hit = f.window.document.querySelector('input')!
  expect(f.evaluate({ type: 'input', path: input.path, fingerprint: input.fingerprint, value: 'new value' })).toMatchObject({ applied: true, value: 'initial' })
  expect((hit as HTMLInputElement).value).toBe('initial')
  expect([clicks, inputs]).toEqual([0, 0])
})

it('returns the native capture-click target handle and prepares its own rectangle inside a focusable viewport', async () => {
  const f = fixture(`<p id="ordinary">Ordinary text</p>
    <div id="viewport" tabindex="0" aria-label="演示播放视口" data-rect="0,0,600,400">
      <div id="next" data-guoling-node-click data-rect="400,20,110,42"><span>02 · 比较</span></div>
      <div id="icon" data-guoling-node-click data-rect="400,80,110,42"></div>
    </div>`)
  const document = f.window.document, target = document.querySelector('#next')!, text = target.querySelector('span')!
  let clicks = 0
  document.addEventListener('click', event => { if (event.composedPath().includes(target)) clicks += 1 }, true)
  Object.defineProperty(document, 'elementFromPoint', { value: (x: number, y: number) =>
    x >= 400 && x < 510 && y >= 20 && y < 62 ? text : document.querySelector('#viewport') })
  const state = f.evaluate()
  expect(state.elements.map(element => {
    const [identity, tag, id] = JSON.parse(element.fingerprint)
    expect(identity).toBeTruthy()
    expect(tag).toBe(element.tag)
    return id
  })).toEqual(['viewport', 'next', 'icon', 'ordinary'])
  expect(state.elements.find(element => element.label === '演示播放视口')!.text).toBe('')
  expect(state.elements.find(element => element.label === '02 · 比较')).toMatchObject({
    tag: 'div', text: '02 · 比较', rect: { x: 400, y: 20, width: 110, height: 42 },
  })
  const context: HtmlPreviewAutomationContext = { webContentsId: 1, tabId: 'preview', bindingPath: 'D:\\lesson\\native.html',
    lease: { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch', revision: 1,
      bindingVersion: 1, url: f.window.location.href } }
  const prepared: HtmlPageActionResult[] = []
  const frames: HtmlActionFramePort = {
    async frameToken() { return 'frame' }, async observe() { return f.evaluate() },
    async act(_context, _token, input) {
      const result = f.evaluate<HtmlPageActionResult>(input)
      prepared.push(result)
      // This DOM-only transport double dispatches after the page operation has
      // validated the target and computed the point; observation dispatches nothing.
      if (result.applied && result.point) {
        const { x, y } = result.point
        document.elementFromPoint(x, y)?.dispatchEvent(new f.window.MouseEvent('click', { bubbles: true, composed: true, clientX: x, clientY: y }))
      }
      return result
    },
    async navigate() {}, onDiagnostic() { return () => {} },
    async capture() { return { png: Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/vS8AAAAASUVORK5CYII=', 'base64')), width: 1, height: 1 } },
  }
  const images = new ObservationImageStore()
  const service = new HtmlActionService({ images, frames, preview: {
    async automationContext() { return context }, async automationContextForDocument() { return context },
  } })
  try {
    await service.beginDocumentRun('native-click', { documentId: 'doc', epoch: 'epoch', revision: 1 })
    const observed = await service.observe('native-click', { query: '02 · 比较', detail: 'full' })
    expect(observed.elements).toHaveLength(1)
    expect(observed.elements[0]).toMatchObject({ label: '02 · 比较', handle: expect.any(String),
      rect: { x: 400, y: 20, width: 110, height: 42 } })
    expect(clicks).toBe(0)
    const result = await service.click('native-click', { operationId: 'choose-page', handle: observed.elements[0]!.handle })
    expect(prepared).toMatchObject([{ applied: true, point: { x: 455, y: 41 }, rect: { x: 400, y: 20, width: 110, height: 42 } }])
    expect(clicks).toBe(1)
    expect(result.actionReceipt).toMatchObject({ dispatch: 'dispatched', application: 'applied', goal: 'unverified' })
  } finally { await images.clearRun('native-click'); service.dispose() }
})

it('keeps native click markers subject to visible geometry, disabled state and hit testing', () => {
  const f = fixture(`<div tabindex="0" aria-label="演示播放视口" data-rect="0,0,600,400">
    <div id="choice" data-guoling-node-click data-rect="580,20,110,42"><span>Clipped choice</span></div>
    <button disabled data-guoling-node-click data-rect="20,80,100,40">Disabled choice</button>
    <div data-guoling-node-click style="display:none">HIDDEN_NATIVE</div>
    <div data-guoling-node-click data-rect="20,500,100,40">OFFSCREEN_NATIVE</div>
  </div><div id="cover"></div>`)
  const target = f.window.document.querySelector('#choice')!
  let hit: Element = target.querySelector('span')!
  Object.defineProperty(f.window.document, 'elementFromPoint', { value: () => hit })
  const state = f.evaluate(), choice = state.elements.find(element => element.label === 'Clipped choice')!
  expect(choice.rect).toEqual({ x: 580, y: 20, width: 20, height: 42 })
  expect(JSON.stringify(visibleReport(state))).not.toMatch(/HIDDEN_NATIVE|OFFSCREEN_NATIVE/)
  const prepare = () => f.evaluate<HtmlPageActionResult>({ type: 'click', path: choice.path, fingerprint: choice.fingerprint })
  expect(prepare()).toMatchObject({ applied: true, point: { x: 590, y: 41 }, rect: choice.rect })
  target.setAttribute('aria-disabled', 'true')
  expect(prepare()).toMatchObject({ applied: false, reason: 'not-clickable' })
  target.removeAttribute('aria-disabled')
  const disabled = state.elements.find(element => element.label === 'Disabled choice')!
  expect(f.evaluate({ type: 'click', path: disabled.path, fingerprint: disabled.fingerprint }))
    .toMatchObject({ applied: false, reason: 'not-clickable' })
  hit = f.window.document.querySelector('#cover')!
  expect(prepare()).toMatchObject({ applied: false, reason: 'covered-element' })
})

it('keeps the actual contenteditable host for nested text and focused input preparation', () => {
  const f = fixture('<div id="editor" contenteditable="true"><p><span>Editable text</span></p></div><div id="empty" contenteditable="true"></div>')
  // Focus belongs to the editing host, not its inherited editable descendants.
  const host = f.window.document.querySelector('#editor')!
  const nested = host.querySelector('span')!
  expect((nested as HTMLElement).isContentEditable).toBe(true)
  Object.defineProperty(f.window.document, 'elementFromPoint', { value: () => nested })
  Object.defineProperty(f.window.document, 'activeElement', { get: () => host })
  const state = f.evaluate()
  expect(state.structure).toEqual(['Editable text'])
  expect(state.elements).toHaveLength(2)
  const target = state.elements.find(element => element.text === 'Editable text')!
  expect(target).toMatchObject({ tag: 'div', label: 'Editable text', editable: true, value: 'Editable text' })
  expect(state.elements.find(element => element.label === '')).toMatchObject({ tag: 'div', editable: true, value: '' })
  expect(f.evaluate({ type: 'input', path: target.path, fingerprint: target.fingerprint, value: 'New text', requireFocus: true }))
    .toMatchObject({ applied: true, value: 'Editable text' })
  expect(host.textContent).toBe('Editable text')
})

it('prioritizes the actual editing host while retaining all ordinary text handles', () => {
  const paragraphs = Array.from({ length: 130 }, (_, index) => `<p>Visible item ${index}</p>`).join('')
  const f = fixture(`${paragraphs}<div contenteditable="true"><p>Editable result</p></div>`)
  const state = f.evaluate()
  expect(state.elements).toHaveLength(131)
  expect(state.elements[0]).toMatchObject({ tag: 'div', label: 'Editable result', editable: true })
  expect(state.structure.at(-1)).toBe('Editable result')
})

it('preserves block and line-break separators inside a text owner while keeping inline text joined', () => {
  const f = fixture('<div contenteditable="true"><p>1</p><p>2</p><p>甲<strong>乙</strong>丙<br>下一行</p></div><button><span style="display:block">First</span><span style="display:block">Second</span></button>')
  const state = f.evaluate()
  expect(state.structure).toEqual(['1 2 甲乙丙 下一行', 'First Second'])
  expect(state.elements.find(element => element.tag === 'div')).toMatchObject({ editable: true, value: '1 2 甲乙丙 下一行' })
  expect(state.elements.find(element => element.tag === 'button')).toMatchObject({ text: 'First Second' })
})

it('does not introduce whitespace or a line-break separator from a hidden subtree', () => {
  const f = fixture('<button>甲<span style="display:none"> <br> </span>乙</button><div contenteditable="true">甲<span style="display:none"> </span>乙</div>')
  const state = f.evaluate()
  expect(state.structure).toEqual(['甲乙', '甲乙'])
  expect(state.elements[0]).toMatchObject({ tag: 'button', text: '甲乙' })
  expect(state.elements[1]).toMatchObject({ tag: 'div', text: '甲乙', editable: true })
})

it('accepts lightweight filtered generation pagination and full detail input without arbitrary maxima', () => {
  const schema = htmlActionToolSchemas['html.observe']
  expect(schema.parse({ purpose: 'diagnostic', query: 'Actual result', offset: 120, limit: 300, cursor: 'generation-page', detail: 'full' }))
    .toEqual({ purpose: 'diagnostic', query: 'Actual result', offset: 120, limit: 300, cursor: 'generation-page', detail: 'full' })
  expect(schema.parse({ offset: 100_000, limit: 100_000 })).toEqual({ offset: 100_000, limit: 100_000 })
  expect(schema.safeParse({ offset: -1 }).success).toBe(false)
  expect(schema.safeParse({ limit: 0 }).success).toBe(false)
  expect(schema.safeParse({ detail: 'source' }).success).toBe(false)
  expect(schema.safeParse({ path: 'not-model-authority' }).success).toBe(false)
})
